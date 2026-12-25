import AVFAudio
import Capacitor
import Foundation
import UIKit
import WebKit
import WebRTC

/// Audio capture, peer connections and playout live outside WKWebView.
/// All engine state is confined to the main queue; WebRTC delegates hop back to it.
@objc(NativeVoicePlugin)
public class NativeVoicePlugin: CAPPlugin, CAPBridgedPlugin {
    private static let initializeSSL: Void = { _ = RTCInitializeSSL() }()
    public let identifier = "NativeVoicePlugin"
    public let jsName = "NativeVoice"
    public let pluginMethods: [CAPPluginMethod] = [
        "requestPermission", "getDevices", "start", "stop", "selectInput",
        "createPeer", "signal", "send", "closePeer", "updateAudio", "setPeerOutboundAudio"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private var factory: RTCPeerConnectionFactory?
    private var localSource: RTCAudioSource?
    private var peers: [String: NativeVoicePeer] = [:]
    private var sessionId: String?
    private var timer: Timer?
    private var expiresAt = ProcessInfo.processInfo.systemUptime
    private var inputEnabled = false
    private var interrupted = false
    private var audioSessionActive = false
    private var statsPending = false
    private var interruptionObserver: NSObjectProtocol?
    private var oldSchedulingPolicy: Int?

    private func main(_ work: @escaping () -> Void) { DispatchQueue.main.async(execute: work) }
    private func event(_ data: JSObject) { notifyListeners("voiceEvent", data: data) }

    @objc func requestPermission(_ call: CAPPluginCall) {
        AVAudioSession.sharedInstance().requestRecordPermission { granted in call.resolve(["granted": granted]) }
    }

    @objc func getDevices(_ call: CAPPluginCall) {
        main {
            // Input enumeration must not activate a capture session at app launch.
            var devices: [JSObject] = [["id": 0, "deviceId": "default", "label": "システムのマイク", "kind": "audioinput"]]
            for port in AVAudioSession.sharedInstance().availableInputs ?? [] {
                devices.append(["id": devices.count, "deviceId": port.uid, "label": port.portName, "kind": "audioinput"])
            }
            call.resolve(["devices": devices])
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        main {
            guard UIApplication.shared.applicationState == .active else {
                call.reject("アプリを前面にしてから接続してください。")
                return
            }
            guard AVAudioSession.sharedInstance().recordPermission == .granted,
                  let id = call.getString("sessionId") else {
                call.reject("マイクの使用を許可してから接続してください。")
                return
            }
            self.shutdown()
            do {
                // WebRTC reapplies this configuration when its audio unit starts.
                let configuration = RTCAudioSessionConfiguration.webRTC()
                configuration.category = AVAudioSession.Category.playAndRecord.rawValue
                configuration.mode = AVAudioSession.Mode.voiceChat.rawValue
                configuration.categoryOptions = [.defaultToSpeaker, .allowBluetooth, .mixWithOthers]
                RTCAudioSessionConfiguration.setWebRTC(configuration)
                try self.configureAudio(configuration, deviceId: call.getString("deviceId") ?? "default")

                _ = Self.initializeSSL
                let factory = RTCPeerConnectionFactory()
                self.factory = factory
                let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: [
                    "googEchoCancellation": String(call.getBool("echoCancellation") ?? true),
                    "googNoiseSuppression": String(call.getBool("noiseSuppression") ?? true),
                    "googAutoGainControl": String(call.getBool("autoGainControl") ?? false)
                ])
                self.localSource = factory.audioSource(with: constraints)
                self.sessionId = id
                if #available(iOS 17.0, *) {
                    self.oldSchedulingPolicy = self.bridge?.webView?.configuration.preferences.inactiveSchedulingPolicy.rawValue
                    self.bridge?.webView?.configuration.preferences.inactiveSchedulingPolicy = .none
                }
                self.interruptionObserver = NotificationCenter.default.addObserver(
                    forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
                ) { [weak self] notification in self?.handleInterruption(notification) }
                self.timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.tick() }
                call.resolve()
            } catch {
                self.shutdown()
                call.reject("iOS音声の開始に失敗しました: \(error.localizedDescription)")
            }
        }
    }

    private func configureAudio(_ configuration: RTCAudioSessionConfiguration, deviceId: String) throws {
        let audio = RTCAudioSession.sharedInstance()
        audio.lockForConfiguration()
        defer { audio.unlockForConfiguration() }
        try audio.setConfiguration(configuration, active: true)
        audioSessionActive = true
        try chooseInput(deviceId)
        // Release the configuration lock before WebRTC initializes its worker/audio threads.
    }

    private func chooseInput(_ deviceId: String) throws {
        let audio = RTCAudioSession.sharedInstance()
        if deviceId == "default" || deviceId.isEmpty {
            // WebRTC's wrapper marks this argument nonnull. AVAudioSession accepts
            // nil to restore system routing; callers already hold the RTC lock.
            try audio.session.setPreferredInput(nil)
            return
        }
        guard let port = audio.session.availableInputs?.first(where: { $0.uid == deviceId }) else {
            throw NSError(domain: "NativeVoice", code: 1, userInfo: [NSLocalizedDescriptionKey: "選択したマイクが見つかりません。"])
        }
        try audio.setPreferredInput(port)
    }

    private func valid(_ call: CAPPluginCall) -> Bool {
        guard sessionId != nil && call.getString("sessionId") == sessionId else {
            call.reject("音声セッションが終了しています。")
            return false
        }
        return true
    }

    @objc func selectInput(_ call: CAPPluginCall) {
        main {
            guard self.valid(call) else { return }
            let audio = RTCAudioSession.sharedInstance()
            audio.lockForConfiguration()
            defer { audio.unlockForConfiguration() }
            do { try self.chooseInput(call.getString("deviceId") ?? "default"); call.resolve() }
            catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func createPeer(_ call: CAPPluginCall) {
        main {
            guard self.valid(call), let factory = self.factory, let source = self.localSource,
                  let id = call.getString("peerId") else { return }
            self.peers.removeValue(forKey: id)?.close()
            let config = RTCConfiguration()
            config.sdpSemantics = .unifiedPlan
            let requested = call.getObject("config") ?? [:]
            config.iceTransportPolicy = requested["iceTransportPolicy"] as? String == "relay" ? .relay : .all
            config.iceServers = (requested["iceServers"] as? [JSObject] ?? []).compactMap { server in
                let urls = (server["urls"] as? [String]) ?? (server["urls"] as? String).map { [$0] } ?? []
                guard !urls.isEmpty else { return nil }
                return RTCIceServer(urlStrings: urls, username: server["username"] as? String ?? "", credential: server["credential"] as? String ?? "")
            }
            let peer = NativeVoicePeer(id: id) { [weak self] data in self?.event(data) }
            guard let connection = factory.peerConnection(with: config, constraints: RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil), delegate: peer) else {
                call.reject("WebRTC接続を作成できませんでした。")
                return
            }
            peer.connection = connection
            let track = factory.audioTrack(with: source, trackId: "voice-\(id)")
            track.isEnabled = false
            peer.localTrack = track
            peer.outboundAudioEnabled = call.getBool("outboundAudioEnabled") == true
            connection.add(track, streamIds: ["voice-\(self.sessionId!)"])
            self.peers[id] = peer
            self.applyAudio()
            if call.getBool("initiator") == true {
                let dataConfig = RTCDataChannelConfiguration()
                peer.setChannel(connection.dataChannel(forLabel: "data", configuration: dataConfig))
                peer.offer()
            }
            call.resolve()
        }
    }

    @objc func signal(_ call: CAPPluginCall) {
        main {
            guard self.valid(call) else { return }
            guard let id = call.getString("peerId"), let peer = self.peers[id], let signal = call.getObject("signal") else {
                call.reject("WebRTC接続が見つかりません。")
                return
            }
            peer.signal(signal) { error in
                if let error = error { call.reject(error.localizedDescription) } else { call.resolve() }
            }
        }
    }

    @objc func send(_ call: CAPPluginCall) {
        main {
            guard self.valid(call) else { return }
            guard let id = call.getString("peerId"), let channel = self.peers[id]?.channel,
                  channel.readyState == .open, let data = call.getString("data")?.data(using: .utf8),
                  channel.sendData(RTCDataBuffer(data: data, isBinary: false)) else {
                call.reject("データチャネルが開いていません。")
                return
            }
            call.resolve()
        }
    }

    @objc func closePeer(_ call: CAPPluginCall) {
        main {
            if call.getString("sessionId") == self.sessionId, let id = call.getString("peerId") {
                self.peers.removeValue(forKey: id)?.close()
            }
            call.resolve()
        }
    }

    @objc func updateAudio(_ call: CAPPluginCall) {
        main {
            guard self.valid(call) else { return }
            let duration = min(3000, max(0, call.getDouble("validForMs") ?? 0)) / 1000
            self.expiresAt = ProcessInfo.processInfo.systemUptime + duration
            self.inputEnabled = call.getBool("inputEnabled") == true
            let volumes = call.getArray("peers", JSObject.self) ?? []
            // Missing tracks stay silent; a new/retired peer must never inherit another peer's gain.
            for (id, peer) in self.peers {
                let gain = volumes.first(where: { $0["peerId"] as? String == id })?["gain"] as? Double ?? 0
                peer.gain = gain.isFinite ? min(10, max(0, gain)) : 0
            }
            self.applyAudio()
            call.resolve()
        }
    }

    @objc func setPeerOutboundAudio(_ call: CAPPluginCall) {
        main {
            guard self.valid(call), let id = call.getString("peerId") else { return }
            if let peer = self.peers[id] {
                peer.outboundAudioEnabled = call.getBool("enabled") == true
                self.applyAudio()
            }
            call.resolve()
        }
    }

    private func applyAudio() {
        let fresh = ProcessInfo.processInfo.systemUptime < expiresAt && !interrupted
        for peer in peers.values {
            peer.localTrack?.isEnabled = fresh && inputEnabled && peer.outboundAudioEnabled
            peer.remoteTrack?.source.volume = fresh ? peer.gain : 0
        }
    }

    private func tick() {
        applyAudio()
        guard !statsPending, let peer = peers.values.first(where: { $0.connection?.connectionState == .connected }),
              let connection = peer.connection else { return }
        statsPending = true
        let requestedSession = sessionId
        connection.statistics { [weak self] report in
            DispatchQueue.main.async {
                guard let self = self, self.sessionId == requestedSession else { return }
                self.statsPending = false
                let level = report.statistics.values.first(where: { $0.type == "media-source" && $0.values["kind"] as? String == "audio" })?.values["audioLevel"] as? NSNumber
                self.event(["type": "level", "level": level?.doubleValue ?? 0,
                            "active": self.peers.values.contains { $0.localTrack?.isEnabled == true }])
            }
        }
    }

    private func handleInterruption(_ notification: Notification) {
        guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        if type == .began { interrupted = true }
        else {
            let options = AVAudioSession.InterruptionOptions(rawValue: notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
            interrupted = !options.contains(.shouldResume)
        }
        applyAudio()
        event(["type": "interruption", "active": interrupted])
    }

    @objc func stop(_ call: CAPPluginCall) {
        main {
            // A late stop from an obsolete capture request cannot stop a newer call.
            if call.getString("sessionId") == self.sessionId { self.shutdown() }
            call.resolve()
        }
    }

    private func shutdown() {
        timer?.invalidate()
        timer = nil
        if let observer = interruptionObserver { NotificationCenter.default.removeObserver(observer) }
        interruptionObserver = nil
        for peer in peers.values { peer.close() }
        peers.removeAll()
        localSource = nil
        factory = nil
        sessionId = nil
        statsPending = false
        interrupted = false
        inputEnabled = false
        if #available(iOS 17.0, *), let raw = oldSchedulingPolicy, let policy = WKPreferences.InactiveSchedulingPolicy(rawValue: raw) {
            bridge?.webView?.configuration.preferences.inactiveSchedulingPolicy = policy
        }
        oldSchedulingPolicy = nil
        if audioSessionActive {
            let audio = RTCAudioSession.sharedInstance()
            audio.lockForConfiguration()
            try? audio.setActive(false)
            audio.unlockForConfiguration()
            audioSessionActive = false
        }
    }

    deinit {
        timer?.invalidate()
        if let observer = interruptionObserver { NotificationCenter.default.removeObserver(observer) }
        for peer in peers.values { peer.close() }
        if audioSessionActive {
            let audio = RTCAudioSession.sharedInstance()
            audio.lockForConfiguration()
            try? audio.setActive(false)
            audio.unlockForConfiguration()
        }
    }
}

private class NativeVoicePeer: NSObject, RTCPeerConnectionDelegate, RTCDataChannelDelegate {
    let id: String
    var connection: RTCPeerConnection?
    var channel: RTCDataChannel?
    var remoteTrack: RTCAudioTrack?
    var localTrack: RTCAudioTrack?
    var outboundAudioEnabled = false
    var gain: Double = 0
    private var closed = false
    private var descriptionSent = false
    private var localCandidates: [RTCIceCandidate] = []
    private var remoteCandidates: [RTCIceCandidate] = []
    private var pendingSignals: [UUID: (Error?) -> Void] = [:]
    private let emit: (JSObject) -> Void

    init(id: String, emit: @escaping (JSObject) -> Void) { self.id = id; self.emit = emit }
    private func event(_ type: String, _ fields: JSObject = [:]) {
        guard !closed else { return }
        emit(fields.merging(["peerId": id, "type": type]) { _, new in new })
    }
    private func onMain(_ body: @escaping () -> Void) { DispatchQueue.main.async { if !self.closed { body() } } }
    private func error(_ error: Error) { event("error", ["message": error.localizedDescription]) }

    func setChannel(_ channel: RTCDataChannel?) {
        self.channel = channel
        channel?.delegate = self
        if channel?.readyState == .open { event("connect") }
    }
    func offer() {
        connection?.offer(for: RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)) { sdp, error in
            self.onMain {
                if let error = error { self.error(error); return }
                if let sdp = sdp { self.setLocal(sdp) { if let error = $0 { self.error(error) } } }
            }
        }
    }
    private func setLocal(_ sdp: RTCSessionDescription, completion: @escaping (Error?) -> Void) {
        connection?.setLocalDescription(sdp) { error in
            self.onMain {
                if error == nil {
                    let signal: JSObject = ["type": sdp.type == .offer ? "offer" : "answer", "sdp": sdp.sdp]
                    self.event("signal", ["signal": signal])
                    self.descriptionSent = true
                    for candidate in self.localCandidates { self.sendCandidate(candidate) }
                    self.localCandidates.removeAll()
                }
                completion(error)
            }
        }
    }
    func signal(_ data: JSObject, completion callback: @escaping (Error?) -> Void) {
        let request = UUID()
        pendingSignals[request] = callback
        let completion: (Error?) -> Void = { [weak self] error in
            self?.onSignalComplete(request, error: error)
        }
        guard let connection = connection else { completion(NSError(domain: "NativeVoice", code: 2)); return }
        if data["type"] as? String == "candidate", let raw = data["candidate"] as? JSObject, let sdp = raw["candidate"] as? String {
            let candidate = RTCIceCandidate(sdp: sdp, sdpMLineIndex: (raw["sdpMLineIndex"] as? NSNumber)?.int32Value ?? 0, sdpMid: raw["sdpMid"] as? String)
            if connection.remoteDescription == nil { remoteCandidates.append(candidate); completion(nil) }
            else { connection.add(candidate) { error in self.onMain { completion(error) } } }
            return
        }
        guard let type = data["type"] as? String, type == "offer" || type == "answer", let sdp = data["sdp"] as? String else {
            completion(NSError(domain: "NativeVoice", code: 3, userInfo: [NSLocalizedDescriptionKey: "無効なWebRTCシグナルです。"])); return
        }
        connection.setRemoteDescription(RTCSessionDescription(type: type == "offer" ? .offer : .answer, sdp: sdp)) { error in
            self.onMain {
                if let error = error { completion(error); return }
                for candidate in self.remoteCandidates {
                    connection.add(candidate) { error in if let error = error { self.onMain { self.error(error) } } }
                }
                self.remoteCandidates.removeAll()
                if type == "answer" { completion(nil); return }
                connection.answer(for: RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)) { answer, error in
                    self.onMain {
                        if let error = error { completion(error); return }
                        guard let answer = answer else { completion(NSError(domain: "NativeVoice", code: 4)); return }
                        self.setLocal(answer, completion: completion)
                    }
                }
            }
        }
    }
    private func onSignalComplete(_ request: UUID, error: Error?) {
        pendingSignals.removeValue(forKey: request)?(error)
    }
    private func sendCandidate(_ candidate: RTCIceCandidate) {
        var raw: JSObject = ["candidate": candidate.sdp, "sdpMLineIndex": Int(candidate.sdpMLineIndex)]
        if let mid = candidate.sdpMid { raw["sdpMid"] = mid }
        let signal: JSObject = ["type": "candidate", "candidate": raw]
        event("signal", ["signal": signal])
    }
    func close() {
        closed = true
        let callbacks = Array(pendingSignals.values)
        pendingSignals.removeAll()
        for callback in callbacks {
            callback(NSError(domain: "NativeVoice", code: 5, userInfo: [NSLocalizedDescriptionKey: "音声接続が終了しました。"] ))
        }
        remoteTrack?.source.volume = 0
        localTrack?.isEnabled = false
        localTrack = nil
        channel?.delegate = nil
        connection?.delegate = nil
        channel?.close()
        connection?.close()
        channel = nil
        connection = nil
        remoteTrack = nil
        localCandidates.removeAll()
        remoteCandidates.removeAll()
    }
    private func receiveTrack(_ track: RTCAudioTrack) {
        // Mute on the WebRTC delegate queue before JS can possibly see a stream event.
        track.source.volume = 0
        onMain { self.remoteTrack = track; self.event("stream") }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {
        if let track = stream.audioTracks.first { receiveTrack(track) }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd rtpReceiver: RTCRtpReceiver, streams: [RTCMediaStream]) {
        if let track = rtpReceiver.track as? RTCAudioTrack { receiveTrack(track) }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
        onMain { self.event("iceStateChange", ["iceState": ["new", "checking", "connected", "completed", "failed", "disconnected", "closed"][min(Int(newState.rawValue), 6)], "gatheringState": "new"]) }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        onMain { if self.descriptionSent { self.sendCandidate(candidate) } else { self.localCandidates.append(candidate) } }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {
        onMain { self.setChannel(dataChannel) }
    }
    func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
        onMain {
            if dataChannel.readyState == .open { self.event("connect") }
            else if dataChannel.readyState == .closed { self.event("close") }
        }
    }
    func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
        if !buffer.isBinary, let data = String(data: buffer.data, encoding: .utf8) { onMain { self.event("data", ["data": data]) } }
    }
}
