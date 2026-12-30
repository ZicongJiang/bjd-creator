# BJD Creator

在浏览器里调整 BJD 头模、检查装配并导出 STL。目前有两个几何测试件，以及青岚头模（面壳和后盖）的眉骨、整体尺寸、爆炸视图，以及壁厚、切割和磁吸连接结构。

## 运行

需要 Node.js 22.12 或更新版本。

```bash
npm ci
npm run dev        # 本地预览，按终端里显示的地址打开
npm test           # 单元测试
npm run build      # 构建到 dist/
```

浏览器测试：

```bash
npx playwright install chromium
npm run test:e2e
```

Blender 对照测试默认跳过，需要指定 Blender 才会运行：

```bash
BLENDER=/Applications/Blender.app/Contents/MacOS/Blender npm test
```

如果用带 `bpy` 包的 Python，改为设置 `BLENDER_PYTHON`，会多跑一项测试壳检查。

## 用 Blender 复核工程

```bash
blender -b --factory-startup --disable-autoexec --python-exit-code 1 \
  --python blender/replay.py -- --project project.json --out output
```

目前只支持 T02 方块。退出码：0 成功，2 工程有误，3 模板缺失或版本不符，4 几何失败。

## 头模控制区域

`tools/build_rig.py` 从面壳、后盖的控制网格 OBJ 和 `tools/qinglan.regions.json` 生成网页用的头模包（`.rig.json`），只需要 Python，不需要 Blender。用法见文件开头。默认控制线写在 `regions.json` 里。

生成双击就能打开的单文件页面：

```bash
npm run build:standalone
```

结果在 `dist-standalone/index.html`，内含网站上的青岚头模，断网也能用。想默认打开别的头模，在命令前加 `HEAD_RIG=assets/头模.rig.json`；那样页面里会含有该头模的数据，公开前先确认授权。

## 目录

| 目录 | 内容 |
|---|---|
| `web/` | 网页、几何生成和检查 |
| `blender/` | 母模模板、生成脚本和回放脚本 |
| `schemas/` | 工程格式、资产清单和文件校验值 |
| `tests/` | 单元测试、浏览器测试和样例工程 |
| `docs/` | 决策记录和素材审核 |

推送到 `main` 会自动测试并部署到 GitHub Pages。进度见 `TODO.md`。

# Reference Website

BJD制作捏脸网站： 
* https://bjdmaker.cn/
* https://facedesigner.cn/
