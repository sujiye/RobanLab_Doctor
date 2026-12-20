'use strict';
// 旧入口只提供诊断。生成补丁需单独调用 code-fixer。
module.exports = { ...require('./deepseek-client.js'), ...require('./code-diagnose.js') };
