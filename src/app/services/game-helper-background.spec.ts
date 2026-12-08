import { Capacitor } from '@capacitor/core';
import { GameHelperService } from './game-helper.service';

describe('Android background voice platform routing', () => {
 for (const platform of ['android', 'ios', 'web']) {
  it('uses Android services only on Android: ' + platform, () => {
   spyOn(Capacitor, 'getPlatform').and.returnValue(platform);
   spyOn(GameHelperService.prototype, 'load');
   const helper = new GameHelperService(null, null, null, null, null);
   expect(helper.IsMobile).toBe(platform === 'android');
   expect(helper.IsIOS).toBe(platform === 'ios');
  });
 }
});
