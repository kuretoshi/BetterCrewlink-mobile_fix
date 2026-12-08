import { WebPlugin } from '@capacitor/core';
export class BetterCrewlinkNativeServiceWeb extends WebPlugin {
    async startBackground() { }
    disconnect() {
        return Promise.resolve({ value: 'Disconnected' });
    }
    showTalking({ color, talking }) {
        return Promise.resolve({ value: `Talking: ${talking}, Color: ${color}` });
    }
    showNotification(_options) {
        return Promise.resolve({ value: 'Notification shown' });
    }
    async echo(options) {
        return options;
    }
}
//# sourceMappingURL=web.js.map