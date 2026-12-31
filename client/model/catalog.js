'use strict';

const ACTIONS = {
  selfcheck: { label: '只读自检', button: '运行只读自检', safe: true },
  plan: { label: '修复计划', button: '运行修复计划', safe: true },
  auto_dry_run: { label: '自动修复 dry-run', button: '运行完整 dry-run', safe: true },
  repair_confirm: { label: '真实修复确认', button: '打开修复确认', safe: false },
  code_repair: { label: '学生代码受控修复', button: '预览代码补丁', safe: false },
  exec_confirm: { label: '高危命令 · 人工确认', button: '审核并批准执行', safe: false },
  calibration: { label: '零位标定', button: '打开零位标定', safe: true },
  identify: { label: '关节 ID 识别', button: '打开关节识别', safe: true },
  visual_diagnosis: { label: '视觉诊断', button: '打开视觉诊断', safe: true },
  motion_fault_review: { label: '核对故障关节与降级方案', button: '核对故障关节', safe: true },
  motion_test: { label: '标准关节运动测试', button: '打开运动测试预演', safe: false },
  demo: { label: '演示模式', button: '运行演示', safe: true },
  connect_robot: { label: '连接机器人', button: '连接机器人', safe: true },
  open_kb: { label: '知识库', button: '打开知识库', safe: true },
  open_reports: { label: '报告', button: '打开报告', safe: true },
  open_safety: { label: '安全规则', button: '打开安全规则', safe: true },
  fleet_manage: { label: '实验室台账', button: '打开台账管理', safe: true }
};

const TOOL_LABELS = {
  get_attention: '读取安全规则',
  list_motion_tests: '查看标准运动目录',
  parse_motion_faults: '解析自然语言故障关节',
  plan_motion_suite: '生成标准与降级运动方案',
  get_motion_result: '查看运动评估',
  get_last_run: '读取最近运行',
  search_manuals: '检索官方手册与源码摘要',
  get_knowledge_profile: '查询设备与课程实验档案',
  search_kb: '检索经验知识库',
  list_reports: '列出报告',
  read_report: '读取报告',
  read_repo_file: '读取仓库代码',
  inspect_student_script: '只读检查学生脚本',
  diagnose_student_code: '学生代码诊断 Agent',
  modify_student_code: '按需求生成学生代码补丁',
  robot_exec: 'SSH 执行',
  robot_ssh_read: 'SSH 执行',
  robot_run_tests: '机器人靶向实测',
  run_diagnosis_workflow: '运行只读工作流',
  compare_robots: '多机状态对比',
  render_widget: '展示交互窗口'
};

const ROBOT_TOOLS = new Set([
  'robot_exec', 'robot_ssh_read', 'robot_run_tests', 'run_diagnosis_workflow',
  'inspect_student_script', 'diagnose_student_code', 'modify_student_code', 'compare_robots', 'get_last_run'
]);

function robotParam() {
  return {
    type: 'string',
    description: '可选：目标机器人别名（如 robot-1、robot-2）。多机器人会话中指定要操作的机器人；不传则为主机器人（当前会话的主机器人与别名列表见系统提示，不要猜测）。'
  };
}

function contextRobots(context) {
  if (!context || !Array.isArray(context.robots)) return [];
  return context.robots.filter((robot) => robot && typeof robot === 'object' &&
    typeof robot.alias === 'string' && robot.alias.trim());
}

const TOOLS = [
  { name:'list_motion_tests', description:'只读列出标准测试与通俗动作字典，可建议预演。禁止代理审批或执行运动。',
    input_schema:{type:'object',properties:{},additionalProperties:false} },
  {
    name: 'parse_motion_faults',
    description: '只读解析学生对机器人关节异常的自然语言描述（如“右胳膊平举抬不起来，左膝盖弯不了”），返回精确关节编号、正常排除片段、歧义反问与未识别片段。存在歧义时应先用通俗中文向学生追问确认，明确后再调用 propose_action("motion_fault_review") 打开确认卡。',
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '学生描述关节异常的原话' },
        supportMode: { type: 'string', enum: ['standing', 'suspended', 'ground_then_suspended'], description: '可选，支撑模式，默认 ground_then_suspended' }
      },
      required: ['text'],
      additionalProperties: false
    }
  },
  {
    name: 'plan_motion_suite',
    description: '只读根据已知或已确认的故障关节清单生成标准/降级验机队列与决策树，不修改台账，不执行运动。',
    input_schema: {
      type: 'object',
      properties: {
        disabledJointIds: { type: 'array', items: { type: 'integer' }, description: '需隔离的关节编号列表（1–22）' },
        supportMode: { type: 'string', enum: ['standing', 'suspended', 'ground_then_suspended'], description: '支撑模式，默认 ground_then_suspended' }
      },
      additionalProperties: false
    }
  },
  { name:'get_motion_result', description:'只读查询本会话运动评估。仿真和软件缓存不能证明真实机械状态。',
    input_schema:{type:'object',properties:{executionId:{type:'string'}},additionalProperties:false} },
  {
    name: 'get_attention',
    description: '读取 ATTENTION/ATTENTION.md 安全规则全文与 SHA-256。回答安全边界、确认规则、禁止操作时使用。',
    input_schema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'get_last_run',
    description: '读取当前会话最近一次已完成运行的结构化摘要（自检/计划/修复/标定/视觉/关节识别）。没有运行记录时返回 no_data。',
    input_schema: { type: 'object', properties: { robot: robotParam() }, additionalProperties: false }
  },
  {
    name: 'search_kb',
    description: '检索本地历史故障经验知识库 kb/cases。用户询问某故障怎么修、有没有历史经验、知识库命中时使用。',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: '故障现象、组件或关键词，例如：下巴相机、零点备份、舵机温度' } },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'get_knowledge_profile',
    description: '查询 K1 结构化设备档案（机型基线、BodyHub 状态机与接口副作用分级）和 K2 课程实验档案（实验必需节点、检查项、常见坑）。需要核对实验准备条件或接口风险分级时使用。',
    input_schema: {
      type: 'object',
      properties: {
        robotModel: { type: 'string', description: '可选，机型名或系统版本，例如 Roban 1.0、Roban 2.0、Ubuntu 16.04' },
        experimentId: { type: 'string', description: '可选，实验档案 id，例如 vision_servo_color_ball、joint_action_choreography、voice_speech_interaction' },
        query: { type: 'string', description: '可选，按自然语言匹配最相关的课程实验档案或接口说明' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'list_reports',
    description: '列出本地自检/实验室验机/修复/视觉诊断/标定报告，可按类型筛选。需要引用报告或查找历史时使用。',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['all', 'selfcheck', 'fleet', 'diagnosis', 'calibration'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'read_report',
    description: '按报告 id 读取 Markdown 内容（最多约 9000 字符，IP 已脱敏）。id 必须先由 list_reports 获得。',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'list_reports 返回的 id，例如 reports/roban-selfcheck-...md' } },
      required: ['id'],
      additionalProperties: false
    }
  },
  {
    name: 'inspect_student_script',
    description: '只读静态检查学生实验脚本（任意可访问路径；仍禁止敏感/系统文件）：语法、依赖可发现性、ROS 话题拼写、运动风险与 Traceback，不会执行脚本也不会修改文件。',
    input_schema: {
      type: 'object',
      properties: {
        targetPath: { type: 'string', description: '目标脚本路径（远端需绝对路径或 ~/；本地任意可访问路径；均禁止敏感/系统文件）' },
        mode: { type: 'string', enum: ['auto', 'local', 'remote'], description: '默认 auto' },
        errorText: { type: 'string', description: '可选，学生提供的报错或 Traceback 文本' },
        robot: robotParam()
      },
      required: ['targetPath'],
      additionalProperties: false
    }
  },
  {
    name: 'robot_exec',
    description: '在当前会话已连接的机器人上执行任意 shell 命令（SSH，全权限：允许管道、引号、重定向、grep/sed/python/多行脚本、读写文件、运行命令；服务端自动 source ROS 环境）。普通读取/分析/修改/运行会直接执行；结果中 ok=false 且 approvalRequired=true 表示该命令属于高危操作（如 StateJump、rostopic pub、rosparam set、roslaunch/rosrun、重启非机器人服务、sudo、后台执行等）——不要重复调用或改写命令绕过，应调用 propose_action(action="exec_confirm", command=<原样命令>, reason=...) 让用户确认后执行；结果中 code="ATTENTION_FORBIDDEN" 表示 ATTENTION 规则明令禁止 Agent 自行执行（重启/关机/杀 ROS 核心进程/卸力/舵机寄存器/写 offset.yaml 等系统配置），只能向用户说明并让其手动处理。grep 等搜索模式不会触发风险误报。机器人地址由服务端持有；未连接返回 ROBOT_NOT_CONNECTED。单次输出约 6000 字符，大目录请用 head/grep 限定。',
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的完整 shell 命令或脚本（例如 grep -rn "StateJump" /home/lemon/student_ws；采用 bash 语法，可用管道/重定向/多行）' },
        reason: { type: 'string', description: '为什么要执行这条命令（一句话）' },
        timeoutMs: { type: 'integer', description: '可选，3000–60000，默认 15000；持续输出命令由远端 timeout 终止并返回采样' },
        robot: robotParam()
      },
      required: ['command'],
      additionalProperties: false
    }
  },
  {
    name: 'robot_run_tests',
    description: '在当前会话已连接的机器人上执行你选择的【只读】靶向实测项（active-probe：一次 SSH 会话内跑多个针对性查询并解析判定）。根据用户描述自主选择最相关的 tests；也可先跑一轮再按结果补跑其它项。返回每项的状态与实测读数。',
    input_schema: {
      type: 'object',
      properties: {
        tests: {
          type: 'array',
          description: '要执行的实测项（可多选）：joints=关节缓存角+舵机温度；servo_scan=总线扫描；camera_chin=下巴相机；camera_realsense=头部相机；bodyhub=BodyHub 状态机/队列/masterID；audio=音频节点；imu=IMU；sensor_temp=SensorHub 温度；battery=电池；foot=脚底压感；nodes=ROS 节点；roslog=rosout/launch 日志；host=主机资源',
          items: {
            type: 'string',
            enum: ['joints', 'servo_scan', 'camera_chin', 'camera_realsense', 'bodyhub', 'audio', 'imu', 'sensor_temp', 'battery', 'foot', 'nodes', 'roslog', 'host']
          }
        },
        reason: { type: 'string', description: '为什么选择这些实测项（一句话）' },
        robot: robotParam()
      },
      required: ['tests'],
      additionalProperties: false
    }
  },
  {
    name: 'run_diagnosis_workflow',
    description: '在当前会话已连接的机器人上自主运行一次【只读】诊断工作流，并返回 summary/checks/findings/hypotheses/plans/planSummary 等紧凑证据（与“最近运行”同结构）。mode：probe=只读基线；baseline=基线+官方手册对照；selfcheck=只读自检；diagnose=自检+归因；plan=检测+知识库修复计划（只读，会刷新当前会话的修复计划）；auto=完整 dry-run（含并行修复预检，不动机器人、不写知识库，耗时较长）。永远不能确认修复：真正修复只能随后 propose_action(repair_confirm) 交给用户在确认弹窗中批准；plan/auto 得到的计划在 20 分钟内可被用户确认执行。',
    input_schema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['probe', 'baseline', 'selfcheck', 'diagnose', 'plan', 'auto'], description: '只读工作流模式，默认 selfcheck' },
        reason: { type: 'string', description: '为什么运行该工作流（一句话）' },
        robot: robotParam()
      },
      required: ['mode'],
      additionalProperties: false
    }
  },
  {
    name: 'compare_robots',
    description: '对当前会话连接的多台机器人做一次【只读】横向状态对比：逐台运行只读探测与自检，生成对比矩阵与每项检查的判定。isolated=仅部分机器人异常（该机器人局部故障，可与正常机器人对照继续查差异）；common=所有机器人同项异常（优先排查共性原因/操作/环境）；unknown=证据不足（离线或未完成），不能当作正常；ok=全部正常。用于多机故障定位：先对比，再针对异常机器人深入调查与分别修复。不会修改或重启任何设备。',
    input_schema: {
      type: 'object',
      properties: {
        robots: {
          type: 'array',
          items: { type: 'string' },
          description: '可选，参与对比的机器人别名列表（如 robot-1、robot-2），默认全部已连接机器人'
        },
        focus: { type: 'string', description: '可选，重点关注的现象/关键词' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'search_manuals',
    description: '按中英文多关键词检索 Roban 官方手册（12 份文档 / 218 页）与本地备份源码摘要（BodyHub/leju_lib_pkg/SensorHub），按相关性排序返回文档名、页码、章节与原文片段。回答官方规格、零点、开机、拆机、接口副作用或课程排障问题时优先使用。',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '中英文关键词，支持多词组合，例如：下巴相机 黑屏、零点 备份、BodyHub 控制权、GetServoPositionAll' },
        doc: { type: 'string', description: '可选，按文档名或摘要文件名片段筛选' },
        limit: { type: 'integer', description: '返回条数上限（1-10），默认 6' }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'read_repo_file',
    description: '只读读取本仓库内的源码/文档/技能定义（skills/、workflow/、templates/、motion/、client/、agent/、.dsh/、kb/、knowledge/、README.md 等），带行号，可分页（startLine/endLine）。用于查清工作流、技能、安全规则或客户端实现细节。',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对仓库根目录的路径，例如 skills/repair.js 或 .dsh/skills/roban-auto-repair/SKILL.md' },
        startLine: { type: 'integer', description: '可选，起始行（1 开始）' },
        endLine: { type: 'integer', description: '可选，结束行（最多一次 300 行）' }
      },
      required: ['path'],
      additionalProperties: false
    }
  },
  {
    name: 'diagnose_student_code',
    description: '对学生实验脚本（任意可访问路径；仍禁止敏感/系统文件）启动多轮【只读】诊断 Agent（静态体检 + 查手册/知识库/自检 + 软硬件分流），默认在判定为 student_software 时继续预演生成最小补丁草案（不写文件）。返回诊断结论、静态检查发现与补丁 edits。得到补丁后必须调用 propose_action(action="code_repair", targetPath, edits) 交给用户在修复弹窗预览 Diff 并确认写入；不要直接把 edits 写在回答里让用户手工改。remote 模式需当前会话已连接机器人。',
    input_schema: {
      type: 'object',
      properties: {
        targetPath: { type: 'string', description: '目标学生脚本路径（本地任意可访问路径；remote 为任意绝对路径或 ~/ 开头；均禁止敏感/系统文件）' },
        symptom: { type: 'string', description: '可选：学生描述的现象' },
        errorText: { type: 'string', description: '可选：报错/Traceback 原文' },
        mode: { type: 'string', enum: ['auto', 'local', 'remote'], description: '默认 auto（会话已连接机器人则走远端）' },
        generateFix: { type: 'boolean', description: '默认 true：诊断为 student_software 时预演补丁草案' },
        robot: robotParam()
      },
      required: ['targetPath'],
      additionalProperties: false
    }
  },
  {
    name: 'modify_student_code',
    description: '针对正常学生 Python 脚本（任意可访问路径；仍禁止敏感/系统文件），按用户自然语言需求（如重复动作、调整幅度/时长、增加日志等）在内存中预演最小受控修改补丁，无需先制造报错诊断。不写文件；得到补丁后必须调用 propose_action(action="code_repair", targetPath, edits, taskMode="modify", instruction=...) 交给用户在弹窗核对 Diff 并确认写入。',
    input_schema: {
      type: 'object',
      properties: {
        targetPath: { type: 'string', description: '目标学生脚本路径' },
        instruction: { type: 'string', description: '用户的自然语言修改需求' },
        mode: { type: 'string', enum: ['auto', 'local', 'remote'], description: '默认 auto（会话已连接机器人则走远端）' },
        robot: robotParam()
      },
      required: ['targetPath', 'instruction'],
      additionalProperties: false
    }
  },
  {
    name: 'render_widget',
    description: '在回答下方嵌入一个可交互的小型活动窗口（仅当系统提示说明当前客户端支持时可用）。kind="choices"：追问澄清或让用户选下一步时提供 2–5 个可点击快捷回复（需要窗口时不要同时调用 propose_action，它会立即结束本轮）；kind="motion_panel"：只读生成运动测试规划/降级验机队列（隔离关节、支撑工况、用例），不执行运动；kind="fleet_panel"：只读展示实验室台账总览与设备状态，客户端内可刷新、查看验收报告；kind="visual_evidence"：本轮消息附带现场照片时，结构化展示画面观察、待验证原因与建议实测。窗口只读；一次回答最多 1–2 个窗口，先调用拿到工具结果再写最终回答。',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['motion_panel', 'fleet_panel', 'choices', 'visual_evidence'], description: '窗口类型' },
        title: { type: 'string', description: '窗口标题（可选）' },
        testId: { type: 'string', description: '仅 motion_panel / visual_evidence：建议载入的运动用例编号（必须存在于运动目录）' },
        disabledJointIds: {
          type: 'array',
          items: { type: 'integer' },
          description: '仅 motion_panel：需要隔离的关节编号列表（1–22）'
        },
        supportMode: {
          type: 'string',
          enum: ['standing', 'suspended', 'ground_then_suspended'],
          description: '仅 motion_panel：支撑工况，默认 ground_then_suspended'
        },
        faultText: { type: 'string', description: '仅 motion_panel：学生故障描述原话（可选）' },
        robotId: { type: 'string', description: '仅 fleet_panel：默认聚焦的台账机器人编号（可选）' },
        question: { type: 'string', description: '仅 choices：展示在选项上方的问题（可选）' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: '仅 choices：2–5 个可点击选项（每个不超过 80 字符，点击后作为用户消息发送）'
        },
        observations: {
          type: 'array',
          items: { type: 'string' },
          description: '仅 visual_evidence：从本轮现场照片中看到的客观画面观察（1–6 条）'
        },
        hypotheses: {
          type: 'array',
          items: { type: 'string' },
          description: '仅 visual_evidence：结合照片与现场描述得出的待验证原因（1–5 条）'
        },
        nextChecks: {
          type: 'array',
          items: { type: 'string' },
          description: '仅 visual_evidence：建议接下来执行的软件实测或标准运动核对（1–5 条）'
        },
        imagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: '仅 visual_evidence：可选，引用本轮真实附件路径子集；不传默认引用本轮全部现场图'
        },
        note: { type: 'string', description: '窗口底部提示语（可选）' }
      },
      required: ['kind'],
      additionalProperties: false
    }
  },
  {
    name: 'propose_action',
    description: '向客户端提交一个动作卡，由用户点击后通过客户端安全流程执行。用于需要用户界面/确认的下一步：selfcheck/plan/auto_dry_run（让用户触发完整工作流）、repair_confirm（打开修复确认弹窗，真实写入必须由用户勾选确认）、code_repair（打开补丁 Diff 预览与确认写入弹窗）、connect_robot（让用户输入当前 IP 并确认连接）、calibration/identify/visual_diagnosis/demo/open_* 等。一次只提交一个动作；纯问答或已有工具能完成的只读调查不要用。',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: Object.keys(ACTIONS) },
        reason: { type: 'string', description: '为什么建议这个动作，一句话；会展示给用户' },
        description: { type: 'string', description: '仅 visual_diagnosis 使用：预先填入视觉诊断的故障描述' },
        text: { type: 'string', description: '仅 motion_fault_review 使用：学生故障描述原文' },
        resolvedJointIds: { type: 'array', items: { type: 'integer' }, description: '仅 motion_fault_review 使用：建议用户核对确认的隔离关节编号列表（1–22）' },
        supportMode: { type: 'string', enum: ['standing', 'suspended', 'ground_then_suspended'], description: '仅 motion_fault_review 使用：建议的支撑模式' },
        draftId: { type: 'string', description: '仅 motion_fault_review 使用：parse_motion_faults 返回的草稿编号' },
        targetPath: { type: 'string', description: '仅 code_repair 使用：建议修改的目标学生脚本路径（任意可访问路径，禁止敏感/系统文件）' },
        planId: { type: 'string', description: '仅 code_repair 使用：由 diagnose_student_code / modify_student_code 返回的服务端预检计划编号' },
        taskMode: { type: 'string', enum: ['repair', 'modify'], description: '仅 code_repair 使用：repair=故障修复，modify=按需求修改正常脚本' },
        instruction: { type: 'string', description: '仅 code_repair（taskMode=modify）使用：自然语言修改需求' },
        mode: { type: 'string', enum: ['auto', 'local', 'remote'], description: '仅 code_repair 使用：目标位置 auto / local / remote' },
        command: { type: 'string', description: '仅 exec_confirm 使用：需要人工批准的高危 SSH 命令（必须是 robot_exec 返回 APPROVAL_REQUIRED 的原样命令，不得改写规避审批）' },
        robot: robotParam(),
        edits: {
          type: 'array',
          description: '仅 code_repair 使用：建议的最小替换列表（用户仍需先预览 Diff 再确认）',
          items: {
            type: 'object',
            properties: {
              oldText: { type: 'string' },
              newText: { type: 'string' },
              replaceAll: { type: 'boolean' }
            },
            required: ['oldText', 'newText'],
            additionalProperties: false
          }
        }
      },
      required: ['action', 'reason'],
      additionalProperties: false
    }
  }
];

module.exports = { ACTIONS, TOOLS, TOOL_LABELS, ROBOT_TOOLS, robotParam, contextRobots };
