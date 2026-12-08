import AudioController from './AudioController.service';
import { ConnectionController } from './ConnectionController.service';
import { SettingsService } from './settings.service';
import { AmongUsState, GameState, Player } from '../common/AmongUsState';
import { CameraLocation, MapType } from '../common/AmongusMap';
import { ISettings } from '../common/ISettings';
import { defaultLobbySettings } from '../voice/types';

describe('native audio game rules', () => {
	function setup() {
		const connection = { lastPing: Date.now() } as ConnectionController;
		const controller = new AudioController(connection, {} as SettingsService);
		const updateAudio = jasmine.createSpy('updateAudio');
		Object.assign(controller, { nativeSession: { running: true, updateAudio } });
		controller.addPeer('socket', { nativePeerId: 'native' });
		controller.setMaxDistance(5);
		const me = { id: 1, clientId: 1, x: 0, y: 0, isDead: false, isImpostor: false } as Player;
		const other = { ...me, id: 2, clientId: 2, x: 1 };
		const state = {
			gameState: GameState.TASKS, players: [me, other], mod: 'NONE',
			currentCamera: CameraLocation.NONE, map: MapType.THE_SKELD, closedDoors: [],
		} as AmongUsState;
		const settings = { enableSpatialAudio: false, masterVolume: 100 } as ISettings;
		const apply = () => {
			const gain = controller.applyVoiceAudio('socket', state, settings, defaultLobbySettings, me, other, -1);
			controller.setPeerGain('socket', gain ?? 0);
			return updateAudio.calls.mostRecent().args;
		};
		return { controller, connection, me, other, state, apply };
	}

	it('preserves distance attenuation when stereo positioning is unavailable', () => {
		const { controller, apply } = setup();
		const [, peers] = apply();
		expect(controller.hasInput).toBeTrue();
		expect(peers[0].gain).toBeGreaterThan(0);
		expect(peers[0].gain).toBeLessThan(1);
	});

	it('silences dead players during a meeting and applies the user mute immediately', () => {
		const { controller, other, state, apply } = setup();
		state.gameState = GameState.DISCUSSION;
		other.isDead = true;
		expect(apply()[1][0].gain).toBe(0);
		other.isDead = false;
		expect(apply()[1][0].gain).toBeGreaterThan(0);
		controller.changeMuteState(false, true);
		expect(apply()[0]).toBeFalse();
		expect(apply()[1][0].gain).toBe(0);
	});

	it('does not renew the native watchdog from stale game state', () => {
		const { connection, apply } = setup();
		connection.lastPing = Date.now() - 4000;
		expect(apply()[2]).toBe(0);
		connection.lastPing = Date.now();
		expect(apply()[2]).toBeGreaterThan(2900);
	});
});
