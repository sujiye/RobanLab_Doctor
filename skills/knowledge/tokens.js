'use strict';

const ZH_STOPWORDS = new Set([
  '怎么', '什么', '为什么', '如何', '请问', '一下', '这个', '那个', '可以', '是否',
  '哪些', '怎样', '哪里', '时候', '出现', '怎么办', '需要', '应该', '关于'
]);

const DOMAIN_ZH_TERMS = [
  '下巴相机', '下巴摄像头', '深度相机', '头部相机', '摄像头', '相机',
  '颜色识别', '人脸识别', '人脸跟踪', '手势识别', '视觉伺服', '红球', '踢球', '黑屏', '无画面', '花屏', '掉帧',
  '零点调试', '零位标定', '零点备份', '零点', '零位', '标定', '偏移', '备份',
  '舵机温度', '舵机扫描', '舵机总线', '舵机', '关节', '手臂', '左臂', '右臂', '双爪', '头部', '腿部', '脚底压感', '压感',
  '右肩外展', '右肩前举', '左肩外展', '左肩前举', '髋偏航', '膝关节', '踝关节',
  '状态机', '控制权', '占用', '空闲', '队列', '缓存角', '编码器', '力矩', '卸力', '加锁', '解锁', '断电', '急停', '红色按键',
  '自动登录', '开机自启', '开机', '关机', '重启', '镜像刷新', '离线镜像', '镜像', '刷新', '再生龙', '拆机',
  '自检手册', '自检程序', '自检', '版本查询', '版本', '更新', '仓库', '磁盘', '电池', '电压', '供电', '线缆', '接口',
  '麦克风阵列', '麦克风', '语音唤醒', '语音', '唤醒', '喇叭', '音频', '陀螺仪', '姿态', '步态', '行走', '平衡', '楼梯',
  '仿真', '动作编排', '写字', '悬空', '吊挂', '平地', '卡死', '不动', '无力', '下垂', '异响', '过热', '冒烟', '焦味', '跌落',
  '话题', '服务', '节点', '拼写', '语法', '依赖', '脚本', '代码', '补丁', '回滚', '复测', '换机', '红字', '报错', '超时', '连接'
];

/* ----------------------------- Tokenizer ------------------------------- */

function stripMarkdown(line) {
  return String(line || '')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^>\s*/, '')
    .replace(/^[-*]\s+/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图]')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\d+\.\s+/, '')
    .trim();
}

/**
 * 提取中英文检索词条：
 *   - primaryTerms：精确 ASCII/技术词、整段中文短语、命中的 Roban 领域词（高权重）
 *   - secondaryTerms：复合标识符拆分子词、中文 2-gram（低权重，保证召回）
 */
function tokenizeQuery(query) {
  const raw = String(query || '').trim();
  const normalized = raw.toLowerCase();
  if (!normalized) {
    return { raw: '', normalized: '', primary: [], secondary: [], all: [] };
  }

  const primarySet = new Set();
  const secondarySet = new Set();

  // 1) ASCII / 标识符 / 路径 / USB ID / 数值
  const asciiMatches = normalized.match(/[a-z0-9_./:-]{2,}/g) || [];
  for (const tok of asciiMatches) {
    const cleaned = tok.replace(/^[:./-]+|[:./-]+$/g, '');
    if (cleaned.length < 2) continue;
    primarySet.add(cleaned);
    // 拆分下划线、斜杠、点号、横杠
    const parts = cleaned.split(/[/_.:-]+/).filter((p) => p.length >= 2);
    if (parts.length > 1) {
      for (const p of parts) secondarySet.add(p);
    }
  }

  // 1b) 原始大小写中的驼峰拆分（例如 GetServoPositionAll -> servo, position）
  const rawCamel = raw.match(/[A-Za-z][A-Za-z0-9_]{2,}/g) || [];
  for (const word of rawCamel) {
    const split = word
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .split(/[\s_]+/)
      .filter((p) => p.length >= 3);
    if (split.length > 1) {
      for (const p of split) secondarySet.add(p);
    }
  }

  // 2) 中文领域词优先抽取
  for (const term of DOMAIN_ZH_TERMS) {
    if (normalized.includes(term)) {
      primarySet.add(term);
    }
  }

  // 3) 按空白/标点拆分的中文词块
  const zhChunks = normalized.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const chunk of zhChunks) {
    if (ZH_STOPWORDS.has(chunk)) continue;
    if (chunk.length <= 6) {
      primarySet.add(chunk);
    } else {
      // 长中文串拆 2-gram；短词典词已在第 2 步提取
      secondarySet.add(chunk);
    }
    if (chunk.length >= 3) {
      for (let i = 0; i <= chunk.length - 2; i += 1) {
        const bg = chunk.slice(i, i + 2);
        if (!ZH_STOPWORDS.has(bg) && !primarySet.has(bg)) {
          secondarySet.add(bg);
        }
      }
    }
  }

  // 兜底：单字或极短查询（如 "检" 或 "v"）
  if (!primarySet.size && !secondarySet.size && normalized.length >= 1) {
    primarySet.add(normalized);
  }

  for (const p of primarySet) secondarySet.delete(p);

  const primary = [...primarySet];
  const secondary = [...secondarySet];
  return {
    raw,
    normalized,
    primary,
    secondary,
    all: [...primary, ...secondary]
  };
}

function countOccurrences(haystack, needle) {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
    if (count >= 20) break;
  }
  return count;
}

module.exports = { stripMarkdown, tokenizeQuery, countOccurrences };
