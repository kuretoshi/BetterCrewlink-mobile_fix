import { Capacitor } from '@capacitor/core';
import { Injectable } from '@angular/core';
import { IDeviceInfo } from './smallInterfaces';
import { AndroidPermissions } from '@awesome-cordova-plugins/android-permissions/ngx';
import { Platform } from '@ionic/angular';
import { ConnectingStage, ConnectionController, ConnectionState } from './ConnectionController.service';
import { AmongUsState } from '../common/AmongUsState';
import { VoiceController } from './voice-controller.service';
import { EventEmitter as EventEmitterO } from 'events';
import { SettingsService } from './settings.service';
import { BetterCrewlinkNativeService } from 'bcl-mobile-overlay';

interface NativeBridgeEvent extends Event {
	action: string;
}

const GAME_STATE_NAMES = ['ロビー', 'タスク', '会議', 'メニュー', '不明'];

/**
 * Human-readable status line for the connecting screen. Pure (and therefore unit-testable)
 * because the view calls it on every change-detection pass while connecting.
 *
 * `oldGameState` is undefined until the second game-state frame arrives, so reading
 * `oldGameState.gameState` unguarded threw a TypeError here. Because the render is triggered
 * synchronously from inside VoiceController's `hostUpdate` handler, that view-layer throw
 * unwound into its catch and marked the whole connection as errored - a missing guard in a
 * status string took down a working connection.
 */
export function connectionStageLabel(
	stage: ConnectingStage,
	ctx: { gamecode?: string; amongusUsername?: string; oldGameState?: AmongUsState }
): string {
	switch (stage) {
		case ConnectingStage.connectingToVoiceServer:
			return 'ボイスサーバーへ接続しています…';
		case ConnectingStage.startingMicrophone:
			return '音声とマイクを初期化しています';
		case ConnectingStage.searchingForHost:
			return `ロビー ${ctx.gamecode} 内のBetterCrewlink PCプレイヤーを検索しています`;
		case ConnectingStage.waitingForHostToEnable:
			return 'PCプレイヤーからの応答を待っています';
		case ConnectingStage.WaitingForGameData:
			return 'プレイヤーからのゲームデータを待っています';
		case ConnectingStage.waitingForYouToJoin: {
			const previousState = ctx.oldGameState ? GAME_STATE_NAMES[ctx.oldGameState.gameState] : undefined;
			return `${ctx.amongusUsername} という名前での参加を待っています → ${previousState ?? '不明'}`;
		}
		case ConnectingStage.parsingGameData:
			return 'ゲームデータを待っています…';
		case ConnectingStage.FullyConnected:
			return 'ゲームへ接続しました';
		default:
			return `不明な接続状態: ${stage}`;
	}
}

export function selectMicrophone(devices: IDeviceInfo[], stored: IDeviceInfo | undefined): IDeviceInfo {
	return devices.find((device) => device.deviceId === stored?.deviceId) ?? devices[0] ?? {
		id: 0,
		label: 'default',
		deviceId: 'default',
		kind: 'audioinput',
	};
}

@Injectable({
	providedIn: 'root',
})
export class GameHelperService {
	playerBanStatus: 'clear' | 'checking' | 'banned' | 'unavailable' = 'clear';
	private playerBanUid = '';
	private playerBanName = '';
	private playerBanGeneration = 0;
	microphones: IDeviceInfo[] = [];
	speakers: IDeviceInfo[] = [];
	IsMobile = false;
	readonly IsIOS = Capacitor.getPlatform() === 'ios';
	private connectionAttempt = 0;
	private nativeLifecycle: Promise<void> = Promise.resolve();
	private background = BetterCrewlinkNativeService;
	error: string;
	overlayPermissionMissing = false;
	events: EventEmitterO = new EventEmitterO();
	audioMuted = () => this.cManager.audioController.audioMuted ?? false;
	microphoneMuted = () =>
		(this.cManager.audioController.microphoneMuted || this.cManager.audioController.audioMuted) ?? false;
	localTalking = () =>
		(this.cManager?.audioController?.localTalking ?? false) ||
		(!!this.cManager?.localPLayer && this.cManager.audioController.isCloneTalking(this.cManager.localPLayer.id));
	constructor(
		private androidPermissions: AndroidPermissions,
		public platform: Platform,
		public cManager: ConnectionController,
		public voiceController: VoiceController,
		private settings: SettingsService
	) {
		this.IsMobile = Capacitor.getPlatform() === 'android';
		this.load();
	}

	reconnect() {
		if (this.playerBanStatus !== 'clear') return;
		if (!this.cManager.audioController.hasInput) { void this.connect(); return; }
		this.cManager.disconnect(false);
		this.cManager.connect(
			this.settings.getVoiceServer(),
			this.settings.get().gamecode.toUpperCase(),
			this.settings.get().username,
			this.settings.get().selectedMicrophone.deviceId,
			this.settings.get().natFix
		);
		setTimeout(() => {
			this.updateViews();
		}, 1500);
	}

	/** Apply a microphone selection during a call without dropping the voice peers. */
	async changeMicrophone(): Promise<void> {
		const deviceId = this.settings.get().selectedMicrophone?.deviceId ?? 'default';
		this.cManager.deviceID = deviceId;
		if (this.cManager.connectionState === ConnectionState.disconnected && !this.cManager.audioController.hasInput)
			return;
		const track = await this.cManager.audioController.restartInput(deviceId);
		if (track) this.cManager.replaceOutboundTrack(track);
	}

	private nativeOperation(work: () => Promise<unknown>): Promise<void> {
		const operation = this.nativeLifecycle.then(async () => { await work(); });
		this.nativeLifecycle = operation.catch((error: unknown) => console.warn('Native voice lifecycle failed', error));
		return operation;
	}

	async connect(): Promise<void> {
		if (this.playerBanStatus !== 'clear') return;
		this.events.emit('beforeConnect');
		this.disconnect();
		const attempt = this.connectionAttempt;
		this.error = undefined;
		this.cManager.connectionState = ConnectionState.connecting;
		this.cManager.connectingStage = ConnectingStage.startingMicrophone;
		this.updateViews();
		try {
			const haspermissions = await this.requestPermissions();
			if (attempt !== this.connectionAttempt) return;
			if (!haspermissions) {
				this.cManager.connectionState = ConnectionState.error;
				this.error = 'マイクの使用が許可されていません。';
				this.updateViews();
				return;
			}
			// Start while visible and after RECORD_AUDIO is granted, before switching to the game.
			if (this.IsMobile) await this.nativeOperation(() => this.background.startBackground());
			if (attempt !== this.connectionAttempt) return;
			this.cManager.deviceID = this.settings.get().selectedMicrophone?.deviceId ?? 'default';
			await this.cManager.audioController.startAudio();
			if (attempt !== this.connectionAttempt) return;
			this.cManager.connect(
				this.settings.getVoiceServer(),
				this.settings.get().gamecode.toUpperCase(),
				this.settings.get().username,
				this.settings.get().selectedMicrophone?.deviceId ?? 'default',
				this.settings.get().natFix
			);
			void this.showNotification().catch(console.warn);
		} catch (error: unknown) {
			if (attempt !== this.connectionAttempt) return;
			this.disconnect();
			this.cManager.connectionState = ConnectionState.error;
			this.error = error instanceof Error ? error.message : '音声の初期化に失敗しました。';
			this.updateViews();
		}
		this.updateViews();
	}

	disconnect(disableBackgroundMode = true) {
		this.connectionAttempt++;
		if (disableBackgroundMode && this.IsMobile)
			void this.nativeOperation(() => this.background.disconnect()).catch(console.warn);
		this.cManager.disconnect(true);
		this.voiceController.reset();
	}

	muteMicrophone() {
		this.cManager.audioController.changeMuteState(!this.cManager.audioController.microphoneMuted, false);
		this.showNotification();
	}

	muteAudio() {
		this.cManager.audioController.changeMuteState(
			this.cManager.audioController.microphoneMuted,
			!this.cManager.audioController.audioMuted
		);
		this.showNotification();
	}

	async showNotification() {
		if (!this.IsMobile) return;
		console.log('showNotification BCL PLUGIN');
		await BetterCrewlinkNativeService.showNotification({
			audiomuted: this.audioMuted(),
			micmuted: this.microphoneMuted(),
			overlayEnabled: this.settings.get().overlayEnabled,
		});
	}

	getError(): string {
		// ConnectionController.error carries game-state/orchestration failures (e.g. from
		// VoiceController's onGameState); this.error carries permission/microphone failures set
		// directly here. Both land on the same error screen, so both must be readable from it.
		return this.cManager.error ?? this.error;
	}

	dismissOverlayWarning() {
		this.overlayPermissionMissing = false;
	}

	async requestPermissions(): Promise<boolean> {
		if (this.IsMobile) {
			try {
				await this.androidPermissions.requestPermissions(['android.permission.RECORD_AUDIO']);
				const permission = await this.androidPermissions.checkPermission('android.permission.RECORD_AUDIO');
				if (!permission.hasPermission) return false;
			} catch {
				return false;
			}
			// Notification denial must not prevent a microphone foreground service.
			try { await this.androidPermissions.requestPermissions(['android.permission.POST_NOTIFICATIONS']); } catch { /* optional */ }
		}

		try {
			await this.cManager.audioController.requestPermissions();
		} catch {
			this.error = 'マイクの使用が許可されていません。';
			return false;
		}
		return true;
	}

	getConnectionStage(): string {
		return connectionStageLabel(this.cManager.connectingStage, this.cManager);
	}

	updateViews() {
		this.events.emit('onChange');
	}

	private async checkPlayerBan(uid: string, name: string, generation: number): Promise<void> {
		let status: 'clear' | 'banned' | 'unavailable' = 'unavailable';
		if (uid.length <= 256 && name.length <= 80) {
			try {
				// isLocal is reported from the desktop host's perspective, not this device's.
				const localClientId = this.cManager.localPLayer?.clientId;
				const observedPlayers = (this.cManager.currentGameState?.players ?? [])
					.filter((player) => player.clientId !== localClientId && !player.disconnected && !player.isDummy)
					.map((player) => ({
						playerUid: player.playerUid?.trim() ?? '',
						playerName: player.name?.trim() ?? '',
						friendCode: player.friendCode?.trim() ?? '',
					}))
					.filter((player) => player.playerUid && player.playerName)
					.slice(0, 29);
				const friendCode = this.cManager.localPLayer?.friendCode?.trim() ?? '';
				status = await this.fetchPlayerBanStatus(uid, name, friendCode, observedPlayers);
			} catch {
				status = 'unavailable';
			}
		}
		if (generation !== this.playerBanGeneration || uid !== this.playerBanUid || name !== this.playerBanName) return;
		const previous = this.playerBanStatus;
		this.playerBanStatus = status;
		this.updateViews();
		if (status === 'clear' && previous !== 'clear') this.connect();
		else if (status !== 'clear') this.disconnect(true);
	}

	private async fetchPlayerBanStatus(
		uid: string,
		name: string,
		friendCode: string,
		observedPlayers: { playerUid: string; playerName: string; friendCode: string }[]
	): Promise<'clear' | 'banned' | 'unavailable'> {
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 7000);
		try {
			const response = await fetch('https://debug-auth.kuretoshi.work/v1/player-bans/check', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ playerUid: uid, playerName: name, friendCode, observedPlayers }),
				signal: controller.signal,
			});
			if (!response.ok) return 'unavailable';
			const result = await response.json();
			return result.banned === true ? 'banned' : result.banned === false ? 'clear' : 'unavailable';
		} finally {
			clearTimeout(timeout);
		}
	}

	load() {
		console.log('load??');

		this.cManager.events.on('onChange', () => {
			this.updateViews();
		});
		this.cManager.events.on('hostUpdate', () => {
			const uid = this.cManager.localPLayer?.playerUid?.trim() ?? '';
			const name = this.cManager.localPLayer?.name?.trim() ?? '';
			if (uid && (uid !== this.playerBanUid || name !== this.playerBanName)) {
				this.playerBanUid = uid;
				this.playerBanName = name;
				this.playerBanStatus = 'checking';
				this.updateViews();
				this.disconnect(true);
				void this.checkPlayerBan(uid, name, ++this.playerBanGeneration);
			}
		});
		setInterval(() => {
			if (this.playerBanUid) void this.checkPlayerBan(this.playerBanUid, this.playerBanName, this.playerBanGeneration);
		}, 15000);

		// Stored settings (including the previously selected microphone) must be in place before
		// devices are enumerated and a default is picked - otherwise the fresh device list's
		// positional id would be matched against (and overwrite) the persisted selection, or the
		// hardcoded default would win before the stored value ever arrived.
		void this.loadAudioDevices();

		// this.connect();

		window.addEventListener('bettercrewlink_notification', (info: NativeBridgeEvent) => {
			console.log('[EVENT] bettercrewlink_notification: ', JSON.stringify(info));
			switch (info.action) {
				case 'REFRESH': {
					this.reconnect();
					break;
				}
				case 'MUTEAUDIO': {
					this.muteAudio();
					break;
				}
				case 'MUTEMICROPHONE': {
					this.muteMicrophone();
					break;
				}
				case 'DISCONNECT': {
					this.disconnect(true);
					break;
				}
				default: {
					console.log('unkown notification action: ', info);
					break;
				}
			}
			console.log('Notification action done');
		});
		this.cManager.events.on('player_talk', async (clientId: number, talking: boolean) => {
			if (!this.IsMobile) {
				return;
			}
			setTimeout(
				() => {
					const player = this.cManager.getPlayer(clientId);
					if (player && this.voiceController.isTalking(clientId) === talking) {
						BetterCrewlinkNativeService.showTalking({
							color: player.colorId,
							talking,
						});
					}
				},
				talking ? 0 : 2000
			);
		});

		this.cManager.audioController.events.on('clone_talk', (clientId: number) => {
			if (!this.IsMobile) return;
			const player = this.cManager.getPlayer(clientId);
			if (!player) return;
			const talking =
				player.clientId === this.cManager.localPLayer?.clientId
					? this.localTalking()
					: this.voiceController.isTalking(clientId);
			BetterCrewlinkNativeService.showTalking({ color: player.colorId, talking });
		});

		this.cManager.audioController.events.on('local_talk', async (talking: boolean) => {
			if (!this.IsMobile) {
				return;
			}
			setTimeout(
				() => {
					if (talking === this.localTalking() && this.cManager.localPLayer) {
						BetterCrewlinkNativeService.showTalking({
							color: this.cManager.localPLayer.colorId,
							talking,
						});
					}
				},
				talking ? 0 : 2000
			);
		});

		window.addEventListener('press_overlay', (info: NativeBridgeEvent) => {
			console.log('[EVENT] press_overlay: ', JSON.stringify(info));
			if (info.action === 'MICROPHONE') {
				this.muteMicrophone();
			} else if (info.action === 'AUDIO') {
				this.muteAudio();
			} else if (info.action === 'REFRESH') {
				this.reconnect();
			}
		});

		window.addEventListener('overlay_permission_missing', () => {
			console.log('[EVENT] overlay_permission_missing');
			// The OS can restart the service (e.g. after the process was killed) independently of
			// whether the user still wants the overlay, so only warn when they've actually asked
			// for it - otherwise this fires for people who turned the overlay off on purpose.
			if (this.settings.get().overlayEnabled) {
				this.overlayPermissionMissing = true;
				this.updateViews();
			}
		});
		// LocalNotifications.on('yes').subscribe((notification) => {
		// 	this.connect();
		// 	this.showNotification();
		// });

		// LocalNotifications.on('click').subscribe((notification) => {
		// 	this.connect();
		// 	this.showNotification();
		// });
	}

	private async loadAudioDevices(): Promise<void> {
		await this.settings.load();
		const devices = await this.cManager.audioController.getDevices();
		this.microphones = devices.filter((device) => device.kind === 'audioinput');
		this.speakers = devices.filter((device) => device.kind === 'audiooutput');
		this.settings.get().selectedMicrophone = selectMicrophone(this.microphones, this.settings.get().selectedMicrophone);
		this.updateViews();
	}
}
