# dmgbuild 配置文件：描述「打开 dmg 时那个窗口」长什么样
# 由 tools/pack-mac.command 调用：
#   dmgbuild -s tools/dmg-settings.py -D app=<.app 路径> -D bg=<1 倍背景图> "卜卜 <ver>" <输出 dmg>
#
# 为什么用它而不是 AppleScript + 访达：脚本控制访达要「自动化」授权，没授权就摆不了图标。
# dmgbuild 是直接写 .DS_Store 二进制，不需要任何系统授权，打包机/CI 都能跑。

import os

app = defines["app"]              # /…/release/mac-arm64/BubuPet.app
bg = defines["bg"]                # /…/prototype/dmg-bg.png（旁边放同名 @2x，dmgbuild 会自己合成 HiDPI tiff）
appname = os.path.basename(app)

format = "UDZO"
compression_level = 9

files = [app]
symlinks = {"Applications": "/Applications"}

background = bg

# 图标位置要和背景图上的箭头端点对上：左边卜卜(180,183) → 右边应用程序(460,183)
icon_locations = {
    appname: (180, 160),
    "Applications": (460, 160),
}

default_view = "icon-view"
window_rect = ((200, 120), (640, 400))   # (左上角屏幕坐标, 窗口尺寸)，和背景图 640×400 一致
icon_size = 128
text_size = 13
label_pos = "bottom"
hide_extensions = [appname]      # 文件名只显示 BubuPet，别拖个 .app 尾巴

show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
arrange_by = None
grid_spacing = 100
