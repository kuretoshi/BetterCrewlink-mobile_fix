import { AndroidPermissions } from '@awesome-cordova-plugins/android-permissions/ngx';
import { Platform } from '@ionic/angular';
import { ConnectionController, ConnectionState } from './ConnectionController.service';
import { GameHelperService } from './game-helper.service';
import { SettingsService } from './settings.service';
import { VoiceController } from './voice-controller.service';

function pending() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => { resolve = done; });
	return { promise, resolve };
}

describe('background voice connection startup', () => {
	function createHelper() {
		spyOn(GameHelperService.prototype, 'load');
		const order: string[] = [];
		const background = {
			startBackground: jasmine.createSpy('startBackground').and.callFake(async () => { order.push('service'); }),
			disconnect: jasmine.createSpy('disconnect').and.returnValue(Promise.resolve()),
		};
		const audio = {
			startAudio: jasmine.createSpy('startAudio').and.callFake(async () => { order.push('microphone'); }),
		};
		const manager = {
			connectionState: ConnectionState.disconnected,
			disconnect: jasmine.createSpy('disconnect'),
			connect: jasmine.createSpy('connect').and.callFake(() => { order.push('connect'); }),
			audioController: audio,
		};
		const helper = new GameHelperService({} as AndroidPermissions, {} as Platform, manager as unknown as ConnectionController,
			{ reset: () => undefined } as VoiceController,
			{ get: () => ({ selectedMicrophone: { deviceId: 'default' }, gamecode: 'ABCDEF', username: 'Player' }), getVoiceServer: () => 'https://voice.invalid' } as unknown as SettingsService);
		helper.IsMobile = true;
		Object.assign(helper, { background });
		spyOn(helper, 'showNotification').and.returnValue(Promise.resolve());
		spyOn(helper, 'requestPermissions').and.callFake(async () => { order.push('permission'); return true; });
		return { helper, order, manager, audio, background };
	}

	it('waits for microphone permission and native service success before starting capture and connecting', async () => {
		const { helper, order } = createHelper();
		await helper.connect();
		expect(order).toEqual(['permission', 'service', 'microphone', 'connect']);
	});

	it('does not capture or connect when the foreground service cannot start', async () => {
		const { helper, manager, audio, background } = createHelper();
		background.startBackground.and.returnValue(Promise.reject(new Error('アプリを前面にしてください')));
		await helper.connect();
		expect(audio.startAudio).not.toHaveBeenCalled();
		expect(manager.connect).not.toHaveBeenCalled();
		expect(helper.error).toBe('アプリを前面にしてください');
		expect(manager.connectionState).toBe(ConnectionState.error);
	});

	it('ignores a permission prompt that completes after disconnect', async () => {
		const { helper, manager, audio, background } = createHelper();
		const prompt = pending();
		(helper.requestPermissions as jasmine.Spy).and.callFake(async () => { await prompt.promise; return true; });
		const connecting = helper.connect();
		helper.disconnect();
		prompt.resolve();
		await connecting;
		expect(background.startBackground).not.toHaveBeenCalled();
		expect(audio.startAudio).not.toHaveBeenCalled();
		expect(manager.connect).not.toHaveBeenCalled();
	});

	it('stops a service whose startup completes after disconnect', async () => {
		const { helper, manager, audio, background } = createHelper();
		const service = pending();
		background.startBackground.and.returnValue(service.promise);
		const connecting = helper.connect();
		// Advance through the initial stop and permission operations into service startup.
		for (let index = 0; index < 8; index++) await Promise.resolve();
		expect(background.startBackground).toHaveBeenCalled();
		helper.disconnect();
		service.resolve();
		await connecting;
		for (let index = 0; index < 4; index++) await Promise.resolve();
		expect(audio.startAudio).not.toHaveBeenCalled();
		expect(manager.connect).not.toHaveBeenCalled();
		expect(background.disconnect).toHaveBeenCalledTimes(2);
	});
});
