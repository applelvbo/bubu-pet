package com.bubu.pet;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/**
 * 只为了弹一次系统「激活设备管理」框而存在的透明空壳。
 *
 * 为什么不能直接在悬浮窗服务里 startActivity：
 * 华为/EMUI 这类 ROM 会把后台发起的第三方 Activity 拦下来（不抛异常，就是不显示），
 * 结果就是长按「锁屏」什么也没发生，或者退回打开卜卜设置页。
 * 自己 App 的 Activity 是能起来的（卜卜有悬浮窗权限，不受后台启动限制），
 * 它一到前台再去拉系统授权框就一定能显示。弹完立刻 finish，不留在任务栈里。
 */
public class LockAskActivity extends Activity {

    private static final int REQ_ADMIN = 4101;
    private boolean asked = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (QuickLaunch.lockReady(this)) {   // 已经授权过了：什么也不用做
            finish();
            return;
        }
        try {
            startActivityForResult(QuickLaunch.adminIntent(this), REQ_ADMIN);
            asked = true;
        } catch (Exception e) {
            finish();
        }
    }

    /** 系统授权框关掉（授权或取消）就收摊，别停在用户面前 */
    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_ADMIN) finish();
    }

    /** 授权框盖上来时这层就进 onStop 了，跟着收掉；个别 ROM 不回结果也不怕 */
    @Override
    protected void onStop() {
        super.onStop();
        if (asked) finish();
    }
}
