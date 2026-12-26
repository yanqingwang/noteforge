import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';

const TAG = 'NoteForge';

export default class EntryAbility extends UIAbility {
  onCreate(_want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(0x0000, TAG, 'onCreate');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    // 沉浸式：内容延伸到状态栏/导航条下方，由 Web 侧 CSS 的 env(safe-area-inset-*) 避让。
    const win = windowStage.getMainWindowSync();
    win.setWindowLayoutFullScreen(true).catch((e: BusinessError) => {
      hilog.warn(0x0000, TAG, 'fullscreen failed %{public}s', e.message);
    });
    // 首次启动的系统栏用浅色底 + 深色图标，与首帧白底一致
    win.setWindowSystemBarProperties({
      statusBarContentColor: '#1A1A1A',
      navigationBarContentColor: '#1A1A1A'
    }).catch(() => {});

    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(0x0000, TAG, 'loadContent failed %{public}s', JSON.stringify(err));
      }
    });
  }

  onWindowStageDestroy(): void {
    hilog.info(0x0000, TAG, 'onWindowStageDestroy');
  }
}
