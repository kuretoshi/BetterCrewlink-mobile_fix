import { Capacitor, PluginListenerHandle, registerPlugin } from '@capacitor/core';
import type { ISettings } from '../common/ISettings';
import type { IDeviceInfo } from '../services/smallInterfaces';
import type { PeerConnectionEvents, PeerListener, SignalData, VoicePeer } from './PeerConnection';

export interface NativeVoiceEvent {
	peerId?: string;
	type: 'signal' | 'stream' | 'connect' | 'data' | 'close' | 'error' | 'iceStateChange' | 'level' | 'interruption';
	signal?: SignalData;
	data?: string;
	message?: string;
	iceState?: RTCIceConnectionState;
	gatheringState?: RTCIceGatheringState;
	level?: number;
	active?: boolean;
}

export interface NativeVoicePlugin {
	requestPermission(): Promise<{ granted: boolean }>;
	getDevices(): Promise<{ devices: IDeviceInfo[] }>;
	start(options: { sessionId: string; deviceId: string; autoGainControl: boolean; echoCancellation: boolean; noiseSuppression: boolean }): Promise<void>;
	stop(options: { sessionId: string }): Promise<void>;
	selectInput(options: { sessionId: string; deviceId: string }): Promise<void>;
	createPeer(options: { sessionId: string; peerId: string; initiator: boolean; config: RTCConfiguration; outboundAudioEnabled: boolean }): Promise<void>;
	setPeerOutboundAudio(options: { sessionId: string; peerId: string; enabled: boolean }): Promise<void>;
	signal(options: { sessionId: string; peerId: string; signal: SignalData }): Promise<void>;
	send(options: { sessionId: string; peerId: string; data: string }): Promise<void>;
	closePeer(options: { sessionId: string; peerId: string }): Promise<void>;
	updateAudio(options: { sessionId: string; inputEnabled: boolean; validForMs: number; peers: { peerId: string; gain: number }[] }): Promise<void>;
	addListener(event: 'voiceEvent', listener: (event: NativeVoiceEvent) => void): Promise<PluginListenerHandle>;
}

export const NativeVoice = registerPlugin<NativeVoicePlugin>('NativeVoice');

/** Native capture/playout only. Signaling and the shared game rules remain in TypeScript. */
export class NativeVoiceSession {
	readonly sessionId = crypto.randomUUID();
	running = false;
	private listener?: PluginListenerHandle;
	private peers = new Map<string, NativeVoicePeer>();
	private closing = false;
	private audioUpdate?: ReturnType<typeof setTimeout>;
	private latestAudio?: Parameters<NativeVoicePlugin['updateAudio']>[0];
	private audioQueuedAt = 0;
	private updatingAudio = false;

	constructor(
		private onLevel: (level: number, active: boolean) => void,
		private onInterruption: (active: boolean) => void,
		private plugin: NativeVoicePlugin = NativeVoice
	) {}

	static supported(): boolean { return Capacitor.getPlatform() === 'ios'; }

	async start(deviceId: string, settings: ISettings): Promise<void> {
		this.listener = await this.plugin.addListener('voiceEvent', (event) => {
			if (this.closing) return;
			if (event.type === 'level') this.onLevel(event.level ?? 0, event.active === true);
			else if (event.type === 'interruption') this.onInterruption(event.active === true);
			else if (event.peerId) this.peers.get(event.peerId)?.receive(event);
		});
		if (this.closing) { await this.listener.remove(); return; }
		await this.plugin.start({
			sessionId: this.sessionId, deviceId,
			autoGainControl: settings.autoGainControl,
			echoCancellation: settings.echoCancellation,
			noiseSuppression: settings.noiseSuppression,
		});
		if (this.closing) { await this.plugin.stop({ sessionId: this.sessionId }); return; }
		this.running = true;
	}

	createPeer(initiator: boolean, config: RTCConfiguration, outboundAudioEnabled = true): NativeVoicePeer {
		const peer = new NativeVoicePeer(this.sessionId, initiator, config, this.plugin, () => this.peers.delete(peer.id), outboundAudioEnabled);
		this.peers.set(peer.id, peer);
		return peer;
	}

	async selectInput(deviceId: string): Promise<void> {
		await this.plugin.selectInput({ sessionId: this.sessionId, deviceId });
	}

	/** One ordered, coalesced bridge update per game frame; never queue stale gains. */
	updateAudio(inputEnabled: boolean, peers: { peerId: string; gain: number }[], validForMs: number): void {
		if (!this.running || this.closing) return;
		this.latestAudio = { sessionId: this.sessionId, inputEnabled, peers, validForMs };
		this.audioQueuedAt = Date.now();
		if (this.audioUpdate || this.updatingAudio) return;
		this.audioUpdate = setTimeout(() => { this.audioUpdate = undefined; void this.flushAudio(); }, 0);
	}

	private async flushAudio(): Promise<void> {
		this.updatingAudio = true;
		try {
			while (this.latestAudio && !this.closing) {
				const frame = this.latestAudio;
				frame.validForMs = Math.max(0, frame.validForMs - (Date.now() - this.audioQueuedAt));
				this.latestAudio = undefined;
				await this.plugin.updateAudio(frame);
			}
		} catch (error) {
			console.warn('Native voice update failed', error);
		} finally { this.updatingAudio = false; }
	}

	stop(): void {
		this.closing = true;
		this.running = false;
		if (this.audioUpdate) clearTimeout(this.audioUpdate);
		this.latestAudio = undefined;
		for (const peer of Array.from(this.peers.values())) peer.destroy();
		void this.plugin.stop({ sessionId: this.sessionId }).catch(console.warn);
		void this.listener?.remove();
	}
}

export class NativeVoicePeer implements VoicePeer {
	readonly id = crypto.randomUUID();
	private destroyed = false;
	private connected = false;
	connectionState: RTCPeerConnectionState = 'new';
	iceConnectionState: RTCIceConnectionState = 'new';
	private listeners: { [E in keyof PeerConnectionEvents]?: PeerListener<E>[] } = {};
	private queue: Promise<void>;
	constructor(
		private sessionId: string, readonly initiator: boolean, config: RTCConfiguration,
		private plugin: NativeVoicePlugin, private onDestroy: () => void, private outboundAudioEnabled = true
	) {
		// Defer creation so callers can register listeners and this session can index the peer first.
		this.queue = Promise.resolve().then(async () => {
			if (!this.destroyed)
				await plugin.createPeer({ sessionId, peerId: this.id, initiator, config, outboundAudioEnabled: this.outboundAudioEnabled });
		}).catch((error: unknown) => this.fail(error));
	}
	get writable(): boolean { return this.connected && !this.destroyed; }
	on<E extends keyof PeerConnectionEvents>(event: E, listener: PeerListener<E>): void {
		if (!this.destroyed) (this.listeners[event] ??= []).push(listener);
	}
	private emit<E extends keyof PeerConnectionEvents>(event: E, ...args: PeerConnectionEvents[E]): void {
		if (!this.destroyed) for (const listener of this.listeners[event] ?? []) listener(...args);
	}
	private fail(error: unknown): void { this.emit('error', error instanceof Error ? error : new Error(String(error))); }
	receive(event: NativeVoiceEvent): void {
		switch (event.type) {
			case 'signal': if (event.signal) this.emit('signal', event.signal); break;
			case 'stream': this.emit('stream', { nativePeerId: this.id }); break;
			case 'connect': this.connected = true; this.connectionState = 'connected'; this.emit('connect'); break;
			case 'data': if (event.data !== undefined) this.emit('data', event.data); break;
			case 'close': this.connected = false; this.connectionState = 'closed'; this.emit('close'); break;
			case 'error': this.fail(new Error(event.message ?? 'Native WebRTC failed')); break;
			case 'iceStateChange':
				this.iceConnectionState = event.iceState ?? 'new';
				this.connectionState = event.iceState === 'completed' ? 'connected' : event.iceState === 'checking' ? 'connecting' : event.iceState ?? 'new';
				this.emit('iceStateChange', event.iceState ?? 'new', event.gatheringState ?? 'new'); break;
		}
	}
	signal(signal: SignalData): Promise<void> {
		this.queue = this.queue.then(async () => {
			if (!this.destroyed) await this.plugin.signal({ sessionId: this.sessionId, peerId: this.id, signal });
		}).catch((error: unknown) => this.fail(error));
		return this.queue;
	}
	send(data: string): void {
		if (this.writable) void this.plugin.send({ sessionId: this.sessionId, peerId: this.id, data }).catch((error: unknown) => this.fail(error));
	}
	replaceAudioTrack(): void { /* Native input routing keeps the sender track. */ }
	setOutboundAudioEnabled(enabled: boolean): void {
		if (this.destroyed || this.outboundAudioEnabled === enabled) return;
		this.outboundAudioEnabled = enabled;
		void this.plugin.setPeerOutboundAudio({ sessionId: this.sessionId, peerId: this.id, enabled })
			.catch((error: unknown) => this.fail(error));
	}
	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.connected = false;
		this.listeners = {};
		this.onDestroy();
		// Preserve ordering when disconnect races native peer creation or SDP completion.
		void this.queue.then(() => this.plugin.closePeer({ sessionId: this.sessionId, peerId: this.id })).catch(console.warn);
	}
}

/** Matches Web Audio's linear distance model, including the graph's fixed z = -0.5. */
export function nativeDistanceGain(position: [number, number] | null, maxDistance: number): number {
	if (!position) return 1;
	const distance = Math.hypot(position[0], position[1], 0.5);
	return Math.max(0, Math.min(1, 1 - (Math.max(0.1, distance) - 0.1) / Math.max(0.001, maxDistance - 0.1)));
}
