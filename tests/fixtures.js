export function makeRecord(overrides = {}) {
  const base = {
    version: 1,
    key: 'BV1xx411c7mD:P1',
    bvid: 'BV1xx411c7mD',
    page: 1,
    url: 'https://www.bilibili.com/video/BV1xx411c7mD/?p=1',
    title: '机器学习入门：梯度下降',
    baseTitle: '机器学习入门',
    partTitle: '梯度下降',
    owner: '测试老师',
    duration: 600,
    subjectKey: '机器学习',
    subjectName: '机器学习',
    keywords: ['梯度下降', '学习率'],
    summary: {
      oneLiner: '用梯度下降优化模型参数，并讨论学习率选择。',
      knowledge: [
        { topic: '梯度下降', evidence: 'transcript', points: ['沿损失函数的负梯度方向更新参数', '学习率控制每次更新步长'] },
        { topic: '学习率', evidence: 'transcript', points: ['过大可能震荡', '过小收敛缓慢'] },
      ],
      terms: [{ term: '梯度', explanation: '函数变化最快的方向' }],
      discussion: ['观众询问学习率经验值'],
      openQuestions: ['没有演示自适应优化器'],
      reviewQuestions: ['学习率过大会怎样'],
      evidenceCaveats: ['自动字幕可能有识别误差'],
    },
    evidence: {
      description: 40,
      tags: ['机器学习'],
      transcript: { available: true, language: 'zh-CN', segments: 3, chars: 120 },
      danmaku: { available: true, sample: 2, total: 20 },
      comments: { available: true, count: 1 },
      stats: { danmaku: 20, reply: 5, favorite: 9 },
      warnings: [],
    },
    processedAt: 1700000000000,
  }
  return { ...base, ...overrides, summary: { ...base.summary, ...(overrides.summary || {}) }, evidence: { ...base.evidence, ...(overrides.evidence || {}) } }
}
