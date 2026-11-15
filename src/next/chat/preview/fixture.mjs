// 会话流预览夹具：一份手工编写的轮次 IR，不来自模型、不来自真实会话。
// 用途只有一个 —— 让 core/ 的节点、折叠、状态点能在离线页里被看见和核对。
// 场景取自真实工作语境（改 PRD 编号 / 跑导出脚本），便于判断文案是否人话。

export const FIXTURE_TURNS = [
  {
    key: 'turn-1',
    title: '把 PRD 第 4 节的内部编号改成业务语言',
    startedAt: 0,
    endedAt: 82_000,
    steps: [
      {
        index: 0,
        items: [
          { kind: 'user', text: '帮我把 PRD 第 4 节的内部编号改成业务语言，别改坏引用。' },
          {
            kind: 'text',
            text: `先确认第 4 节里内部编号出现的位置，再动手改。

**两类编号**要分开处理：

- \`SLC-\` 开头的是旧编号，需要换成业务语言
- \`UC-\` 开头的是用例编号，保留不动

| 位置 | 出现次数 | 处理 |
|---|---|---|
| 第 4 节正文 | 12 | 替换 |
| 接口文档引用 | 1 | 同步 |

先跑一次定位，确认没有漏网的：

\`\`\`bash
rg -n "SLC-|UC-" docs/prd
\`\`\``,
          },
          { kind: 'tool', name: 'Grep', input: { pattern: 'SLC-|UC-', path: 'docs/prd' }, result: '3 处匹配', status: 'done', ms: 240 },
          { kind: 'tool', name: 'Read', input: { file_path: 'docs/prd/PRD-V0.2.md' }, result: '共 320 行', status: 'done', ms: 180 },
        ],
      },
      {
        index: 1,
        items: [
          { kind: 'text', text: '共 3 处，都在第 4 节。开始替换并跑一次构建校验。' },
          { kind: 'tool', name: 'Edit', input: { file_path: 'docs/prd/PRD-V0.2.md' }, result: '已替换 12 处', status: 'done', ms: 96 },
          { kind: 'tool', name: 'Bash', input: { command: 'npm run build' }, result: '构建成功', status: 'done', ms: 14_200 },
          {
            kind: 'text',
            text: `第 4 节的内部编号已全部换成业务语言，接口文档里的引用也同步更新，构建通过。

行内代码也走同一条渲染管线：\`npm run build\` 退出码 0。`,
          },
        ],
      },
    ],
  },
  {
    key: 'turn-2',
    title: '再把导出脚本跑一遍',
    startedAt: 82_000,
    endedAt: 263_000,
    steps: [
      {
        index: 0,
        items: [
          { kind: 'user', text: '再把导出脚本跑一遍。' },
          { kind: 'text', text: '先确认输出目录可写。' },
          { kind: 'tool', name: 'Bash', input: { command: 'node scripts/export.mjs' }, result: 'EACCES: permission denied, open dist/out.pdf', status: 'failed', ms: 640 },
          { kind: 'text', text: '输出目录没有写权限，换到临时目录再试一次。' },
          { kind: 'tool', name: 'Bash', input: { command: 'node scripts/export.mjs --out tmp' }, result: '导出完成', status: 'done', ms: 2_100 },
          { kind: 'compaction', note: '上下文压缩：前 6 轮工具输出已折叠' },
          { kind: 'text', text: '导出成功，正在核对页数。' },
        ],
      },
    ],
  },
  {
    key: 'turn-3',
    title: '核对导出的页数和目录',
    running: true,
    steps: [
      {
        index: 0,
        items: [
          { kind: 'user', text: '顺便核对一下页数和书签目录。' },
          { kind: 'text', text: '我先读页数信息，再抽一页书签检查。' },
          { kind: 'tool', name: 'Bash', input: { command: 'pdfinfo tmp/out.pdf' }, status: 'running' },
        ],
      },
    ],
  },
];

// 一个必然会出现的未知节点：闭集之外的东西不能白屏，必须显示原始 JSON（§6 fallback）。
export const FIXTURE_WITH_UNKNOWN = FIXTURE_TURNS.concat([
  {
    key: 'turn-4',
    title: '未知节点兜底示例',
    startedAt: 263_000,
    endedAt: 264_000,
    steps: [{ index: 0, items: [{ kind: 'future_node', payload: { id: 'x', note: '闭集之外的节点' } }] }],
  },
]);
