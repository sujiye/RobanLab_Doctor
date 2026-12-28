# RobanLab Doctor 收尾验收核查

> **合并更新**　下表记录的是 `f6a0199` 时的核查结果。后续合入的 `49af3b9` 已新增单机综合报告接口 `/api/fleet/report`、运动与观察记录回填、台账覆盖率导出，并在运动准备和执行时合并台账禁用关节。A3、A4、D2 的相应代码缺口已得到处理，仍需现场验收。本次多机相机修复范围仍限 Roban 1.0。

核查日期 2026-12-28。依据《收尾分工与验收基准(1).md》第五节 A1–G1，并核对第二节阻断项和第三节接口。文档基线为 `0341ea1`，当前分支为 `main`，核查基线 `f6a0199` 比文档多 9 次提交。本次多机扩展是该版本之上的本地改动。

**结论：不能按文档结题。** 23 条中 19 条有部分实现，D3 的专项真机验收缺证，C3 按字面标准未通过，F3 和 G1 未见完整交付。没有一条在本次核查中具备全部验收证据。“部分”可能只有后端，也可能代码已齐、缺真机证据。这个分类不能用于计算完成百分比。

全程未连接机器人，未启动项目服务、运动执行器、控制读、标定或真机修复。未运行项目全量测试。核查资料限于附件、Git 可见文件、本地新代码与隔离测试。附件提及的两份后端 QA 报告未随当前仓库提供。`6e9ea0b` 提交说明提到实机与回归验证，不能据此认定已通过本版每项场景。忽略目录、实验室设备、团队其他电脑中的证据不在本次视野内。

## 逐项核查

| 编号 | 判断 | 已有证据 | 尚缺或待核实 |
|---|---|---|---|
| A1 设备台账与接入 | 部分 | `skills/fleet-registry.js` 支持编号、地址、机型、禁用关节。`tools/setup-ssh-keys.js`、`skills/ssh-run.js` 有密钥部署和临时密码。报告按编号命名。本次窗口可新增编号和地址。 | Windows 完整编辑、坏损关节维护、20 台稳定接入与同名设备复核。 |
| A2 多机并行体检 | 部分 | `client/server.js` 有按地址锁、批量队列、连接切换保护、运动忙态。`templates/probe.sh` 匹配 D435 的 USB 标识。新增组对比实际并发受上限约束。 | 20 台真机耗时、掉线、跨入口互斥、D435 现场复测。地址锁无法辨认同一实体的多个网络别名。 |
| A3 单机综合报告 | 部分 | `skills/report.js` 可保留指定实验室编号与 IP。运动结果及观察有独立接口。 | `fleet-registry.updateMotion` 未见业务调用，未找到贯通静态、逐关节覆盖、预演批准、观察、隔离、换机建议的向导和综合报告。多机差异报告不承担此功能。 |
| A4 总览表 | 部分 | `/api/fleet/export` 有 Markdown 和 CSV，含禁用关节及运动结论列。 | 运动列没有完整回填链路，Windows 缺完整总览和导出操作，未见 20 台实际汇总。 |
| B1 真机排障 | 部分 | `skills/code-inspect.js` 在加载 ROS 前关闭严格未定义变量检查，Kinetic 优先 python。`code-patch.js`、`client/server.js` 和 Windows 的 `CodeRepairBody.qml` 支持预览、确认、备份、复查、回滚。 | 缺语法错误、话题错误各自的 Roban 1.0 端到端记录及还原证据。 |
| B2 按需求修改 | 部分 | 已有模型补丁草案、多行 Diff 及受控写入基础。 | `resolveCodeMode` 接受 auto/local/remote。未实现约定的 repair/modify 与 instruction，未见 Windows 双模式切换和正常脚本真机改逻辑验收。模型通用命令工具不能替代受控修改链路。 |
| B3 软硬件分流 | 部分 | 代码诊断、症状分析、标准运动目录和查询结果工具已存在。 | `client/model.js` 有 list_motion_tests，未见完整的 motion_test 动作卡直达 Windows 预演、观察回传、硬件定性及换机报告。 |
| B4 安全边界 | 部分 | `skills/safety.js`、`code-patch.js`、`robot-read.js` 有路径和操作风险限制。症状入口识别红旗，`general-diagnosis-workflow.js` 跳过探测、自检、主动实测。 | 未证明所有入口都能秒停。`robot_exec` 可执行一般远端命令，高危分级确认和禁令仍需单独验收。不能用补丁入口测试代替全部写入渠道。 |
| C1 多词检索 | 部分 | `knowledge-engine.js`、`deepseek-client.js` 和 `client/model.js` 接入手册、源码摘要、设备/实验档案、案例。离线查“零点 备份”首两条为零点调试第 2 页、教员手册第 27 页。 | “下巴相机 黑屏”默认前 6 条均为摘要或索引，page 均为空。需要补足可直接复核的手册页。 |
| C2 热力图 | 部分 | `skills/knowledge-telemetry.js` 和 GET `/api/knowledge/heatmap` 返回 axes、matrix、命中率及 recentCitations。 | Windows `KBPage.qml` 和状态层未见相应调用、二维展示及点击溯源。 |
| C3 脱敏 | 未通过 | 当前 kb 文本与其可见历史变更中，常见 IPv4、密钥特征未命中。测试文件中有 MODEL_TEST_KEY 标记。 | 按“整个 Git 零 IP”字面要求，`workflow/dual-adapter.js`、手册与测试文件出现地址字面量，含示例。不能据此声称泄露真实凭据。未穷尽二进制、历史密码和所有密钥形式。 |
| D1 运动用例 | 部分 | `motion/registry.json` 共 45 条，18 条 draft、27 条 simulation_checked。CP-ARM-RIGHT-ALT 使用 13/15/19，CP-LEGS-SUSPENDED-FULL 含 1/7。 | 未见正式批准状态。仅有注册条目和仿真标记无法证明悬空大幅度动作安全。 |
| D2 预演和门禁 | 部分 | `motion-registry.js` 输出 previewFrames，`motion-gate.js` 校验计划绑定、急停说明、现场确认、七项吊挂、禁用冲突与 409 替代推荐。 | 缺 Windows 3D 动画与观察表单。服务端运动入口取 body.disabledJointIds，未见强制合并台账禁用清单，不能假设登记后自动隔离。 |
| D3 急停与恢复 | 缺真机证据 | `tools/motion_executor.py` 有信号处理、清理与 preReady、masterId=0 复核。 | 未见可追溯的实机中断及控制权释放记录。未执行任何中断演练。 |
| E1 标定与手机 | 部分 | 服务端已映射 calibrate / calibrate-verify，Windows 有标定页、测量 JSON 和复检入口，`tools/phone-camera` 有手机工具。 | 缺手机同网拍照、导入、生成本地补丁和人工复检的连续实测证据。 |
| E2 控制读 | 部分 | `skills/joint-identify.js` 和 `workflow/ui-adapter.js` 处理 read_failed、release_failed 等状态。 | 待实机批准、读角、释放与 Windows 错误展示证据。 |
| E3 主动实测 | 部分 | `active-probe.js` 把实测检查项并入 checks，归因层能收到合并结果。报告读取 activeTests。上传检查完整图片结构并用随机后缀和独占创建。 | `general-hypothesis.js` 未直接接收 activeTests 的步骤和读数，未证明每类专项读数准确改变结论。缺真实照片与报告对照。 |
| E4 差异修复 | 部分 | 原有 `workflow/dual-check-workflow.js` 支持双机 CLI。本次扩展在 Windows 和 HTTP 提供 2–20 台同组差异检测、单目标单次审批、复检及经验回写。 | 已通过隔离测试。缺双真机下巴相机场景、实机复检与经验记录。 |
| E5 异常容错 | 部分 | `selfcheck.js` 有 120 秒开机宽限与主控检查。`client/model.js` 区分 MODEL_TIMEOUT 与 MODEL_NETWORK。 | 整套 Windows 流程在 SSH 断连、占用、模型断网等场景的稳定性待验。 |
| F1 干净机交付 | 部分 | `package_native.py` 已包含 motion、tools、知识索引、Node 与 QML。Electron 清单包含 motion/tools。服务端报告与运动调试使用数据目录。本次两种打包均排除 reports/fleet。 | 未打包或在无 Node/Python 的干净电脑运行。打包脚本存在本机 Node 路径默认值，需核对构建环境及 SSH 依赖，文档要求的新页面也未齐。 |
| F2 离线演示 | 部分 | 有 demo 流程和示例截图，新增的模拟测试仅供开发验证。 | 缺含 20 台汇总、单机报告、Diff、3D 回放和热力图的完整离线包。 |
| F3 结题材料 | 未见完整交付 | 有技术调研文档与报告生成脚本。 | 未见本版 20 台实测、结题报告、PPT 和录屏一套互相对应的提交。 |
| G1 课程调参 | 未见完整交付 | 有课程档案和通用代码补丁基础。 | 未见白名单参数表单、范围、默认值恢复及生效验证。按附件属于核心验收后的加分项。 |

## 其它阻断项与优先顺序

- 文档描述的旧问题有多项已改。除表中项目外，`workflow/dsh-workflow.js` 已对安全、检测失败提前返回，并检查计划一致性。`desktop/main.js` 对中文路径复制做了处理。服务端对代码审计、运动 Debug 使用数据目录，独立 CLI 的默认目录仍需分入口确认。
- **先处理安全缺口。** 统一台账禁用关节和各入口门禁，核对远端命令、代码修改及红旗症状的审批路径。在具备证据前，不将这些功能认定为现场安全可用。
- **再接通交付链。** 补综合报告与总览，完成 Windows 预演、观察和热力图。代码修改应把操作意图与本地/远端位置分开，以免现有 mode 语义冲突。
- **最后补验收证据。** 需要由实验室具备条件的人员安排真机和干净机验收。应关联设备编号、构建版本、各项结果、异常处理与人工签字，避免把历史报告数量当成设备数量。仓库可见 21 份旧 Markdown 报告，不等于已验收 20 台。

## 本次新增功能与验证

操作说明见 [多机对比](fleet-compare.md)。只检查了多机相关的离线流程，不对其它功能给出运行保证。Node 侧使用虚拟设备、替身 SSH 和替身执行器，整合实际自检、诊断、修复计划、安全审查、复检及临时知识库。Windows 侧用隔离的 PySide6 和模拟接口，在 QQuickWidget 中离屏加载实际报告页面并模拟选择、预览、改选、确认、复检及关闭刷新。未连接真实后端。
