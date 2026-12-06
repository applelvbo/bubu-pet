package com.bubu.pet;

import android.app.admin.DeviceAdminReceiver;

/* 只为「锁屏」而存在：device_admin.xml 里只声明了 force-lock，
   所以系统授权框里只会写「锁屏」，不会出现清数据、改密码那些吓人的条目。 */
public class PetDeviceAdmin extends DeviceAdminReceiver {
}
