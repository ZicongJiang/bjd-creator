# 待办

编号对应任务书 PDF。

- [x] **T01 搭建仓库**
  - 产物：`web/`、`schemas/`、`.github/workflows/pages.yml`
  - 验证：锁定依赖安装、类型检查和构建通过；在 `/bjd-e2e/` 子路径下用 Chromium 打开，无需登录，也没有请求外部地址
  - 未验证：GitHub Actions 实际部署
- [x] **T02 形变写入文件**
  - 产物：`blender/build_probe.py`、`blender/replay.py`、`web/src/core/morph.ts`
  - 验证：宽度 0 / 0.5 / 1 导出为 20 / 22 / 24 mm；五组参数下，网页与 Blender 的 STL 顶点相差小于 0.01 mm
  - 未验证：桌面版 Blender（测试用的是同版本的 `bpy` 包）
- [x] **T03 空心件分件**
  - 产物：`web/src/production/`
  - 验证：两件 STL 可独立回读且封闭；三条孔道畅通；定位键、眼珠、颈球过大和单眼堵塞均被拦截；取消后可继续编辑
  - 未验证：切片软件和实物打印
- [ ] **T04 接收 R01 并审核外形**：等待用户提供头模或三视图
- [ ] T05–T12 首版其余任务
- [ ] T13–T20 只保留头模相关部分，见 `docs/decisions.md`
