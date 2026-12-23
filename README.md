# BJD Creator

在浏览器里调整 BJD 头模、检查装配并导出 STL。目前完成了 T01–T03，只有几何测试件，还没有头模。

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

## 目录

| 目录 | 内容 |
|---|---|
| `web/` | 网页、几何生成和检查 |
| `blender/` | 母模模板、生成脚本和回放脚本 |
| `schemas/` | 工程格式、资产清单和文件校验值 |
| `tests/` | 单元测试、浏览器测试和样例工程 |
| `docs/` | 决策记录和素材审核 |

进度见 `TODO.md`。

# Reference Website

BJD制作捏脸网站： 
* https://bjdmaker.cn/
* https://facedesigner.cn/
