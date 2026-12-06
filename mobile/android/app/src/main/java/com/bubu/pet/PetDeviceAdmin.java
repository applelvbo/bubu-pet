package com.bubu.pet;

import android.app.admin.DeviceAdminReceiver;
import android.content.Context;
import android.content.Intent;

/* 只为「锁屏」而存在：device_admin.xml 里只声明了 force-lock，
   所以系统授权框里只会写「锁屏」，不会出现清数据、改密码那些吓人的条目。 */
public class PetDeviceAdmin extends DeviceAdminReceiver {

    /* 授权成功：桌面上说一声，别让人猜「到底授权上了没」 */
    @Override
    public void onEnabled(Context c, Intent intent) {
        if (PetService.INSTANCE != null) PetService.INSTANCE.sayPublic("好啦，长按就能锁屏了");
    }

    /* 在系统里把授权收回去：也说一声，免得长按突然变成打开卜卜还不明白为什么 */
    @Override
    public void onDisabled(Context c, Intent intent) {
        if (PetService.INSTANCE != null) PetService.INSTANCE.sayPublic("锁屏授权被关掉了");
    }
}
