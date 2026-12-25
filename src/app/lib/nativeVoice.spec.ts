import { NativeVoiceEvent, NativeVoicePeer, NativeVoicePlugin, NativeVoiceSession, nativeDistanceGain } from './nativeVoice';
import { ISettings } from '../common/ISettings';

function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	const promise = new Promise<T>((done) => { resolve = done; });
	return { promise, resolve };
}

function fakePlugin() {
	let receive!: (event: NativeVoiceEvent) => void;
	const plugin = {
		start: jasmine.createSpy('start').and.returnValue(Promise.resolve()),
		stop: jasmine.createSpy('stop').and.returnValue(Promise.resolve()),
		createPeer: jasmine.createSpy('createPeer').and.returnValue(Promise.resolve()),
		setPeerOutboundAudio: jasmine.createSpy('setPeerOutboundAudio').and.returnValue(Promise.resolve()),
		closePeer: jasmine.createSpy('closePeer').and.returnValue(Promise.resolve()),
		signal: jasmine.createSpy('signal').and.returnValue(Promise.resolve()),
		send: jasmine.createSpy('send').and.returnValue(Promise.resolve()),
		updateAudio: jasmine.createSpy('updateAudio').and.returnValue(Promise.resolve()),
		remove: jasmine.createSpy('remove').and.returnValue(Promise.resolve()),
		addListener: (_event: string, callback: (event: NativeVoiceEvent) => void) => {
			receive = callback;
			return Promise.resolve({ remove: plugin.remove });
		},
	};
	return { plugin, api: plugin as unknown as NativeVoicePlugin, receive: (event: NativeVoiceEvent) => receive(event) };
}

describe('native iOS voice lifecycle', () => {
	it('stops a native microphone granted after the user disconnected', async () => {
		const { plugin, api } = fakePlugin();
		const capture = deferred<void>();
		plugin.start.and.returnValue(capture.promise);
		const session = new NativeVoiceSession(() => undefined, () => undefined, api);
		const start = session.start('default', {} as ISettings);
		await Promise.resolve();
		session.stop();
		capture.resolve();
		await start;
		expect(session.running).toBeFalse();
		expect(plugin.stop).toHaveBeenCalledWith({ sessionId: session.sessionId });
		expect(plugin.remove).toHaveBeenCalled();
	});

	it('orders SDP and close after pending native peer creation', async () => {
		const { plugin, api } = fakePlugin();
		const creating = deferred<void>();
		plugin.createPeer.and.returnValue(creating.promise);
		const peer = new NativeVoicePeer('call', true, { iceTransportPolicy: 'relay', iceServers: [{ urls: 'turn:relay.invalid' }] }, api, () => undefined);
		await Promise.resolve();
		const signal = peer.signal({ type: 'answer', sdp: 'answer' });
		peer.destroy();
		expect(plugin.closePeer).not.toHaveBeenCalled();
		creating.resolve();
		await signal;
		await Promise.resolve();
		expect(plugin.signal).not.toHaveBeenCalled();
		expect(plugin.closePeer).toHaveBeenCalledWith({ sessionId: 'call', peerId: peer.id });
		expect(peer.writable).toBeFalse();
		expect(plugin.createPeer.calls.mostRecent().args[0].config.iceTransportPolicy).toBe('relay');
	});

	it('delivers native data and stream handles only to their owning peer', async () => {
		const fake = fakePlugin();
		const session = new NativeVoiceSession(() => undefined, () => undefined, fake.api);
		await session.start('default', {} as ISettings);
		const peer = session.createPeer(false, {});
		const onStream = jasmine.createSpy('stream');
		const onData = jasmine.createSpy('data');
		peer.on('stream', onStream);
		peer.on('data', onData);
		fake.receive({ peerId: 'retired', type: 'data', data: 'ignored' });
		fake.receive({ peerId: peer.id, type: 'stream' });
		fake.receive({ peerId: peer.id, type: 'data', data: 'radio' });
		expect(onStream).toHaveBeenCalledWith({ nativePeerId: peer.id });
		expect(onData).toHaveBeenCalledWith('radio');
		expect(onData).toHaveBeenCalledTimes(1);
		session.stop();
		fake.receive({ peerId: peer.id, type: 'data', data: 'late' });
		expect(onData).toHaveBeenCalledTimes(1);
	});

	it('starts a restricted native peer muted and sends only that peer a gate change', async () => {
		const { plugin, api } = fakePlugin();
		const peer = new NativeVoicePeer('call', true, {}, api, () => undefined, false);
		await Promise.resolve();
		expect(plugin.createPeer.calls.mostRecent().args[0].outboundAudioEnabled).toBeFalse();
		peer.setOutboundAudioEnabled(true);
		expect(plugin.setPeerOutboundAudio).toHaveBeenCalledWith({ sessionId: 'call', peerId: peer.id, enabled: true });
	});

	it('coalesces a frame and preserves mute updates while a bridge call is pending', async () => {
		const fake = fakePlugin();
		const session = new NativeVoiceSession(() => undefined, () => undefined, fake.api);
		await session.start('default', {} as ISettings);
		const update = deferred<void>();
		fake.plugin.updateAudio.and.returnValues(update.promise, Promise.resolve());
		session.updateAudio(true, [{ peerId: 'first', gain: 1 }], 2000);
		session.updateAudio(false, [{ peerId: 'first', gain: 0 }], 2000);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(fake.plugin.updateAudio).toHaveBeenCalledTimes(1);
		expect(fake.plugin.updateAudio.calls.first().args[0].inputEnabled).toBeFalse();
		session.updateAudio(false, [], 0);
		update.resolve();
		await Promise.resolve();
		await Promise.resolve();
		expect(fake.plugin.updateAudio.calls.mostRecent().args[0].peers).toEqual([]);
		expect(fake.plugin.updateAudio.calls.mostRecent().args[0].validForMs).toBe(0);
		session.stop();
	});
});

describe('native distance attenuation', () => {
	it('matches the existing panner linear model and silences its maximum distance', () => {
		expect(nativeDistanceGain([0, 0], 2)).toBeCloseTo(1 - 0.4 / 1.9, 6);
		expect(nativeDistanceGain([2, 0], 2)).toBe(0);
		expect(nativeDistanceGain([100, 100], 2)).toBe(0);
		expect(nativeDistanceGain(null, 2)).toBe(1);
	});
});
