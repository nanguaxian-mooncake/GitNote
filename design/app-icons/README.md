# GitNote 应用图标候选

状态：**已选定 GitHub 风格 04（黑白猫脸徽章，`github-style/gh-04-cat-note-badge.png`）并接入 Android**；原浅色候选与其他 GitHub 风格候选保留备查。

- `contact-sheet.png`：6 个候选的编号对比图（含 56px 缩略预览）。
- `contact-sheet-small.png`：仅 72px 小图预览，检查小尺寸可读性。
- 候选均为 1024×1024 PNG，已去除生成水印，原始生成文件保留在 `D:/GitNote/vibe_images/`。

| 编号 | 文件 | 概念 |
| --- | --- | --- |
| 01 | `icon-01-sage-branch.png` | 鼠尾草便签：翻角纸页 + 横纵分支节点 |
| 02 | `icon-02-cream-ribbon.png` | 奶油书签：深绿书签卡 + Y 形分支 + 琥珀圆点 |
| 03 | `icon-03-mint-notebook.png` | 薄荷笔记本：打开的书页 + 分支节点 |
| 04 | `icon-04-layered-cards.png` | 叠层卡片：便签 + 书签带 + 节点曲线 |
| 05 | `icon-05-branch-loop.png` | 深绿徽章：奶油线条分支/环形抽象符号 |
| 06 | `icon-06-dark-charcoal.png` | 暗夜便签：炭黑绿底 + 发光薄荷分支 |

### GitHub 风格候选（黑白极简，`github-style/`）

状态：**已选定 04（黑白猫脸徽章）并接入 Android**。Android 生成资源位于 `android/app/src/main/res/mipmap-*` 与 `mipmap-anydpi-v26/`，预览见 [`github-style/selected-04-android-preview.png`](./github-style/selected-04-android-preview.png)。对比图见 [`github-style/contact-sheet.png`](./github-style/contact-sheet.png)，小尺寸预览见 [`github-style/contact-sheet-small.png`](./github-style/contact-sheet-small.png)。

| 编号 | 文件 | 概念 |
| --- | --- | --- |
| 01 | `github-style/gh-01-note-cat-dark.png` | 暗夜猫耳便签：GitHub 深底 + 猫耳便签 + 负空间 Y 分支 |
| 02 | `github-style/gh-02-mono-circle.png` | 黑白圆形：白底黑圆 + 白色便签分支 |
| 03 | `github-style/gh-03-bookmark-branch-mono.png` | 暗底书签：暗底白色书签 + 黑色 Y 分支节点 |
| 04 | `github-style/gh-04-cat-note-badge.png` | 黑白猫脸徽章：黑底白猫脸，分支当尾巴 |
| 05 | `github-style/gh-05-white-cat-tile.png` | 白底猫耳便签：深底白方块 + 黑色猫耳便签分支 |
| 06 | `github-style/gh-06-inverted-cards.png` | 黑白圆章：白底黑圆 + 叠页折角与节点折线 |

选定后需生成 Android 各密度 mipmap 与自适应图标前景/背景（`mipmap-anydpi-v26`），再重新构建 Release；未选定前不要删除候选。
