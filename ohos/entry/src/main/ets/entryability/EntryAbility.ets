import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { NativeBridge } from '../core/NativeBridge';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';

const TAG = 'NoteForge';

export default class EntryAbility extends UIAbility {
  onCreate(_want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(0x0000, TAG, 'onCreate');
    // 沙箱目录必须在 UI 起来之前交给 Rust：Index 页的 aboutToAppear 里注入时，
    // 首次启动（localStorage 为空）Web 端 get_default_vault 可能抢在前面返回 null。
    try {
      new NativeBridge().dispatch('setBaseDir', JSON.stringify(this.context.filesDir));
    } catch (e) {
      hilog.error(0x0000, TAG, 'setBaseDir (onCreate) failed %{public}s', String(e));
    }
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
