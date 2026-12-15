// 北师大版教材真题（来自孩子当前使用的课本，非编撰示例题）
// 来源：北师大版《义务教育教科书·数学》七年级上册/八年级上册/九年级上册（2022年版课标修订）
// 答案说明：answer / analysis 来自教材正文例题解答，或对教材题目做严格数学验算后给出；
//           每题 src 字段标注具体来源章节与教材页码（印刷页码），srcNo 标注教材原题序号。
// 本文件只提供"追加题目"，不改动 DEFAULT_QUESTIONS 中任何已有题目。

const TEXTBOOK_QUESTIONS_RAW = [
  // 七上 第二章 有理数及其运算 —— 有理数的乘方（教材例题，印刷第64页）
  {
    id: 'tb-7s2-01', chapterId: '7s2', type: 'fill', difficulty: 2,
    point: '有理数的乘方',
    stem: '计算：(-3)⁴ 与 -3⁴ 的值分别是多少？它们相等吗？',
    options: null,
    answer: '81 与 -81，不相等',
    analysis: '(-3)⁴ 表示 4 个 -3 相乘，(-3)×(-3)×(-3)×(-3)=81；-3⁴ 表示 3⁴ 的相反数，即 -(3×3×3×3)=-81。二者不相等，括号决定了负号是否参与乘方。',
    src: '北师大版七年级上册 第二章 有理数及其运算·有理数的乘方（教材例题）',
    srcNo: '例题（乘方）', score: '', note: '答案来自教材乘方法则与例题，经乘方运算核对。'
  },
  {
    id: 'tb-7s2-02', chapterId: '7s2', type: 'fill', difficulty: 2,
    point: '有理数的乘方',
    stem: '计算：(-1/2)³ 与 -(-2)³ 的值。',
    options: null,
    answer: '-1/8 与 8',
    analysis: '(-1/2)³=(-1/2)×(-1/2)×(-1/2)=-1/8；(-2)³=-8，所以 -(-2)³=-(-8)=8。',
    src: '北师大版七年级上册 第二章 有理数及其运算·有理数的乘方（教材例1）',
    srcNo: '例1', score: '', note: '答案来自教材例1解答，经乘方运算核对。'
  },

  // 八上 第一章 勾股定理 —— 一定是直角三角形吗（教材例题，印刷第10页）
  {
    id: 'tb-8s1-01', chapterId: '8s1', type: 'solve', difficulty: 3,
    point: '勾股定理的逆定理',
    stem: '一个零件的形状如图，按规定这个零件中 ∠A 和 ∠DBC 都应为直角。工人师傅量得这个零件各边尺寸如下（单位 cm）：AB=3，AD=4，BD=5，BC=12，CD=13。这个零件符合要求吗？请说明理由。',
    options: null,
    answer: '符合要求',
    analysis: '在 △ABD 中，AB²+AD²=3²+4²=9+16=25=5²=BD²，由勾股定理的逆定理，△ABD 是直角三角形，∠A 是直角。在 △BCD 中，BD²+BC²=5²+12²=25+144=169=13²=CD²，所以 △BCD 也是直角三角形，∠DBC 是直角。两个角都符合规定，故零件符合要求。',
    src: '北师大版八年级上册 第一章 勾股定理·一定是直角三角形吗（教材例题，印刷第10页）',
    srcNo: '例题（图1-14、图1-15）', score: '', note: '答案与解答来自教材正文例题；题干已用文字给出图中各边长度，无需配图。'
  },

  // 九上 第二章 一元二次方程 —— 配方法（教材例1、例2，印刷第38-39页）
  {
    id: 'tb-9s2-01', chapterId: '9s2', type: 'solve', difficulty: 2,
    point: '用配方法解一元二次方程',
    stem: '用配方法解方程：x² + 8x − 9 = 0。',
    options: null,
    answer: 'x₁=1，x₂=−9',
    analysis: '移项得 x²+8x=9；两边都加一次项系数 8 的一半的平方，得 x²+8x+4²=9+4²，即 (x+4)²=25；两边开平方得 x+4=±5，所以 x+4=5 或 x+4=−5，故 x₁=1，x₂=−9。',
    src: '北师大版九年级上册 第二章 一元二次方程·配方法（教材例1，印刷第38页）',
    srcNo: '例1', score: '', note: '答案与解答步骤来自教材例1。'
  },
  {
    id: 'tb-9s2-02', chapterId: '9s2', type: 'solve', difficulty: 3,
    point: '用配方法解一元二次方程',
    stem: '用配方法解方程：3x² + 8x − 3 = 0。',
    options: null,
    answer: 'x₁=1/3，x₂=−3',
    analysis: '两边都除以 3，得 x²+(8/3)x−1=0；移项得 x²+(8/3)x=1；配方得 x²+(8/3)x+(4/3)²=1+(4/3)²，即 (x+4/3)²=25/9；开平方得 x+4/3=±5/3，故 x₁=1/3，x₂=−3。',
    src: '北师大版九年级上册 第二章 一元二次方程·配方法（教材例2，印刷第38-39页）',
    srcNo: '例2', score: '', note: '答案与解答步骤来自教材例2。'
  },
  {
    id: 'tb-9s2-03', chapterId: '9s2', type: 'solve', difficulty: 3,
    point: '一元二次方程的应用',
    stem: '一个小球从地面以 15 m/s 的初速度竖直向上弹出，它在空中运动的高度 h（单位 m）与时间 t（单位 s）满足 h=15t−5t²。小球何时能达到 10 m 高？',
    options: null,
    answer: '1 s 和 2 s 时',
    analysis: '令 h=10，得 15t−5t²=10，整理得 t²−3t+2=0，因式分解 (t−1)(t−2)=0，解得 t₁=1，t₂=2。所以小球在 1 s 和 2 s 时高度都是 10 m（上升和下降各一次）。',
    src: '北师大版九年级上册 第二章 一元二次方程·配方法（教材"思考·交流"，印刷第39页）',
    srcNo: '思考·交流(1)', score: '', note: '题干来自教材，答案由方程 15t−5t²=10 严格验算得出。'
  },

  // 九上 第三章 图形的相似 —— 探索三角形相似的条件（教材例1，印刷第67页）
  {
    id: 'tb-9s4-01', chapterId: '9s4', type: 'fill', difficulty: 2,
    point: '相似三角形的判定与性质',
    stem: '在 △ABC 中，D、E 分别是边 AB 和 AC 上的点，且 DE∥BC。已知 AB=7，AD=5，DE=10，求 BC 的长。',
    options: null,
    answer: '14',
    analysis: '因为 DE∥BC，所以 △ADE∽△ABC（两角分别相等）。相似三角形对应边成比例：AD/AB = DE/BC，即 5/7 = 10/BC，解得 BC = 10×7÷5 = 14。',
    src: '北师大版九年级上册 第三章 图形的相似·探索三角形相似的条件（教材例1，印刷第67页）',
    srcNo: '例1（图3-6）', score: '', note: '题干来自教材例1；平行关系已用文字给出，无需配图；答案由相似比严格验算。'
  }
];

const TEXTBOOK_QUESTIONS = TEXTBOOK_QUESTIONS_RAW.map(function (row) {
  return {
    id: row.id, chapterId: row.chapterId, type: row.type, difficulty: row.difficulty,
    point: row.point, stem: row.stem, options: row.options, answer: row.answer,
    analysis: row.analysis,
    src: row.src, srcNo: row.srcNo, score: row.score, note: row.note,
    diagram: null
  };
});
