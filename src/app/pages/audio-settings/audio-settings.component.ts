import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { GameHelperService } from '../../services/game-helper.service';
import { IDeviceInfo } from '../../services/smallInterfaces';
import { SettingsService } from '../../services/settings.service';
import { createVoiceEffectPreview, VoiceEffectPreview, VoiceEffectPreviewKind } from './voiceEffectPreview';
import { getVoiceEffectTuning } from '../../common/VoiceEffectTuning';

@Component({
	selector: 'app-audio-settings',
	templateUrl: './audio-settings.component.html',
	styleUrls: ['./audio-settings.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false,
})
export class AudioSettingsComponent implements OnInit, OnDestroy {
	private onChangeListener = () => this.changeDetectorRef.detectChanges();
	private onBeforeConnect = () => this.stopVoiceEffectTest();
	isVoiceEffectTestRunning = false;
	voiceEffectTestEnabled = true;
	voiceEffectTestVolume = 70;
	voiceEffectTestError = '';
	selectedVoiceEffect: VoiceEffectPreviewKind = 'disguise';
	private testContext?: AudioContext;
	private testStream?: MediaStream;
	private testSource?: MediaStreamAudioSourceNode;
	private testGain?: GainNode;
	private testEffect?: VoiceEffectPreview;
	private testEffectKind?: VoiceEffectPreviewKind;
	private testGeneration = 0;

	constructor(
		public gameHelper: GameHelperService,
		private changeDetectorRef: ChangeDetectorRef,
		private settings: SettingsService
	) {}

	getSettings() {
		return this.settings.get();
	}

	onSettingsChange() {
		this.settings.save();
	}

	/** Capture and processing toggles change the input graph and need a fresh track. */
	onInputProcessingChange(): void {
		this.onSettingsChange();
		void this.gameHelper.changeMicrophone();
	}

	/** Gain and sensitivity values can change without rebuilding the input graph. */
	onAudioSettingChange() {
		this.onSettingsChange();
		this.gameHelper.cManager.audioController.updateMicrophoneSettings(this.settings.get());
	}

	onVoiceEffectChange() {
		this.onSettingsChange();
		if (this.testEffect && this.testEffectKind !== this.selectedVoiceEffect) {
			this.stopVoiceEffectTest();
			void this.toggleVoiceEffectTest();
			return;
		}
		this.testEffect?.update(getVoiceEffectTuning(this.getSettings(), this.selectedVoiceEffect));
		this.connectTestPreview();
	}

	async toggleVoiceEffectTest() {
		if (this.isVoiceEffectTestRunning) return this.stopVoiceEffectTest();
		if (this.gameHelper.IsIOS && (this.gameHelper.cManager.connectionState === 1 ||
			this.gameHelper.cManager.audioController.hasInput)) {
			this.voiceEffectTestError = 'iOSでは通話を切断してからマイクテストを開始してください。';
			return;
		}
		this.stopVoiceEffectTest();
		const generation = this.testGeneration;
		this.voiceEffectTestError = '';
		try {
			const settings = this.getSettings();
			const deviceId = settings.selectedMicrophone?.deviceId;
			const stream = await navigator.mediaDevices.getUserMedia({
				video: false,
				audio: {
					deviceId: deviceId && deviceId.toLowerCase() !== 'default' ? { exact: deviceId } : undefined,
					autoGainControl: false,
					echoCancellation: true,
					noiseSuppression: true,
				},
			});
			if (generation !== this.testGeneration) {
				stream.getTracks().forEach((track) => track.stop());
				return;
			}
			const AudioContextCtor = window.webkitAudioContext || window.AudioContext;
			const context = new AudioContextCtor();
			this.testStream = stream;
			this.testContext = context;
			this.testSource = context.createMediaStreamSource(stream);
			this.testGain = context.createGain();
			const effect = await createVoiceEffectPreview(context, this.selectedVoiceEffect, getVoiceEffectTuning(settings, this.selectedVoiceEffect));
			if (generation !== this.testGeneration) {
				effect.dispose();
				return;
			}
			this.testEffect = effect;
			this.testEffectKind = this.selectedVoiceEffect;
			this.isVoiceEffectTestRunning = true;
			this.connectTestPreview();
		} catch {
			if (generation !== this.testGeneration) return;
			this.stopVoiceEffectTest();
			this.voiceEffectTestError = 'マイクテストを開始できませんでした';
		}
	}

	stopVoiceEffectTest() {
		this.testGeneration++;
		this.isVoiceEffectTestRunning = false;
		try { this.testSource?.disconnect(); } catch { /* already disconnected */ }
		try { this.testGain?.disconnect(); } catch { /* already disconnected */ }
		this.testEffect?.dispose();
		void this.testContext?.close();
		this.testStream?.getTracks().forEach((track) => track.stop());
		this.testContext = undefined;
		this.testStream = undefined;
		this.testSource = undefined;
		this.testGain = undefined;
		this.testEffect = undefined;
		this.testEffectKind = undefined;
	}

	private connectTestPreview() {
		if (!this.testContext || !this.testSource || !this.testGain || !this.testEffect) return;
		try { this.testSource.disconnect(); } catch { /* already disconnected */ }
		try { this.testEffect.output.disconnect(); } catch { /* already disconnected */ }
		try { this.testGain.disconnect(); } catch { /* already disconnected */ }
		this.testGain.gain.value = this.voiceEffectTestVolume / 100;
		if (this.voiceEffectTestEnabled) {
			this.testSource.connect(this.testEffect.input);
			this.testEffect.output.connect(this.testGain);
		} else {
			this.testSource.connect(this.testGain);
		}
		this.testGain.connect(this.testContext.destination);
	}

	onSpeakerChange() {
		this.onSettingsChange();
		this.gameHelper.cManager.audioController.setSpeaker(this.settings.get().selectedSpeaker?.deviceId);
	}

	compareFn(e1: IDeviceInfo | undefined, e2: IDeviceInfo | undefined): boolean {
		if (!e1 || !e2) return e1 === e2;
		return e1.deviceId === e2.deviceId;
	}

	ngOnInit() {
		this.gameHelper.events.on('onChange', this.onChangeListener);
		this.gameHelper.events.on('beforeConnect', this.onBeforeConnect);
	}

	ngOnDestroy() {
		this.gameHelper.events.off('onChange', this.onChangeListener);
		this.gameHelper.events.off('beforeConnect', this.onBeforeConnect);
		this.stopVoiceEffectTest();
	}
}
