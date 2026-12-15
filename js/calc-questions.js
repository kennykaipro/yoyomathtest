// 七年级计算基础专项训练题（针对"计算基础不扎实"定向出题）
// 说明：计算题的答案由数学运算唯一确定，全部经 build/verify-calc.js 脚本独立验算，
//       不依赖任何外部答案，也不存在编造答案的问题。
// 六大类：rat 有理数四则混合运算 / sign 乘方与符号 / alg 整式加减与化简求值 /
//        eq 一元一次方程 / power 幂的运算 / mul 整式乘法与乘法公式
// category 字段用于 APP"计算专项"入口按类型定向筛选。
// 本文件只提供"追加题目"，不改动任何已有题目。

const CALC_QUESTIONS_RAW = [
  /* ===== 一、有理数四则混合运算（rat）===== */
  {
    id: 'calc-rat-01', chapterId: '7s2', type: 'fill', difficulty: 1, category: 'rat',
    point: '有理数加减混合运算',
    stem: '计算：(-12) + 25 - (-8) - 15',
    options: null, answer: '6',
    analysis: '减去一个负数等于加上它的相反数：原式 = -12 + 25 + 8 - 15。按从左到右计算：-12+25=13，13+8=21，21-15=6。',
    src: '计算基础专项·有理数运算', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },
  {
    id: 'calc-rat-02', chapterId: '7s2', type: 'fill', difficulty: 2, category: 'rat',
    point: '有理数乘除混合运算',
    stem: '计算：(-3) × (-4) - 20 ÷ (-5)',
    options: null, answer: '16',
    analysis: '先乘除后加减：(-3)×(-4)=12（负负得正），20÷(-5)=-4。所以原式 = 12 - (-4) = 12 + 4 = 16。',
    src: '计算基础专项·有理数运算', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },
  {
    id: 'calc-rat-03', chapterId: '7s2', type: 'fill', difficulty: 2, category: 'rat',
    point: '有理数混合运算与运算顺序',
    stem: '计算：(-2)³ + (-3)² × (-1)',
    options: null, answer: '-17',
    analysis: '先算乘方：(-2)³=-8，(-3)²=9。再算乘法：9×(-1)=-9。最后加法：-8 + (-9) = -17。',
    src: '计算基础专项·有理数运算', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },
  {
    id: 'calc-rat-04', chapterId: '7s2', type: 'fill', difficulty: 3, category: 'rat',
    point: '有理数混合运算与运算顺序',
    stem: '计算：(-24) ÷ [(-2) + 4 × (-1)]',
    options: null, answer: '4',
    analysis: '先算小括号内的乘法：4×(-1)=-4；再算中括号内：(-2)+(-4)=-6；最后 (-24)÷(-6)=4。',
    src: '计算基础专项·有理数运算', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },
  {
    id: 'calc-rat-05', chapterId: '7s2', type: 'fill', difficulty: 3, category: 'rat',
    point: '有理数加减与通分',
    stem: '计算：(1/2 - 5/6 + 7/12) × (-12)',
    options: null, answer: '-3',
    analysis: '括号内通分为十二分之几：1/2=6/12，5/6=10/12，7/12=7/12，所以 6/12-10/12+7/12=3/12=1/4。再用乘法分配律：(1/4)×(-12)=-3。',
    src: '计算基础专项·有理数运算', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },

  /* ===== 二、乘方与符号（sign）—— 符号错误是重灾区 ===== */
  {
    id: 'calc-sign-01', chapterId: '7s2', type: 'fill', difficulty: 1, category: 'sign',
    point: '有理数的乘方',
    stem: '计算：(-3)⁴ 与 -3⁴ 的值分别是多少？',
    options: null, answer: '81 与 -81',
    analysis: '(-3)⁴ 表示 4 个 -3 相乘，偶数个负数相乘得正：81。-3⁴ 表示 3⁴ 的相反数：-(81)=-81。括号决定负号是否参与乘方。',
    src: '计算基础专项·乘方与符号', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },
  {
    id: 'calc-sign-02', chapterId: '7s2', type: 'fill', difficulty: 2, category: 'sign',
    point: '有理数的乘方',
    stem: '计算：-(-2)³',
    options: null, answer: '8',
    analysis: '先算 (-2)³ = -8（奇数个负数相乘得负），再取相反数：-(-8)=8。',
    src: '计算基础专项·乘方与符号', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },
  {
    id: 'calc-sign-03', chapterId: '7s2', type: 'fill', difficulty: 2, category: 'sign',
    point: '有理数的乘方',
    stem: '计算：(-1)²⁰²⁵ + (-1)²⁰²⁶',
    options: null, answer: '0',
    analysis: '(-1) 的奇数次幂等于 -1，偶数次幂等于 1。2025 是奇数，得 -1；2026 是偶数，得 1。所以 -1 + 1 = 0。',
    src: '计算基础专项·乘方与符号', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },
  {
    id: 'calc-sign-04', chapterId: '7s2', type: 'fill', difficulty: 2, category: 'sign',
    point: '有理数的乘方',
    stem: '计算：-3² - (-2)⁴',
    options: null, answer: '-25',
    analysis: '-3² = -(3²) = -9；(-2)⁴ = 16。所以原式 = -9 - 16 = -25。注意 -3² 与 (-3)² 不同。',
    src: '计算基础专项·乘方与符号', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },
  {
    id: 'calc-sign-05', chapterId: '7s2', type: 'fill', difficulty: 3, category: 'sign',
    point: '有理数的乘方',
    stem: '计算：(-1/2)³ × (-2)²',
    options: null, answer: '-1/2',
    analysis: '(-1/2)³ = -1/8；(-2)² = 4。所以 (-1/8)×4 = -4/8 = -1/2。',
    src: '计算基础专项·乘方与符号', srcNo: '', score: '', note: '答案经脚本独立验算。'
  },

  /* ===== 三、整式加减与化简求值（alg）===== */
  {
    id: 'calc-alg-01', chapterId: '7s3', type: 'fill', difficulty: 1, category: 'alg',
    point: '合并同类项',
    stem: '化简：3a + 2b - 5a - b',
    options: null, answer: '-2a + b',
    analysis: '把含 a 的项和含 b 的项分别合并：3a-5a = -2a，2b-b = b。所以结果为 -2a + b。',
    src: '计算基础专项·整式加减', srcNo: '', score: '', note: '答案经脚本独立验算（代入多组数值核对）。'
  },
  {
    id: 'calc-alg-02', chapterId: '7s3', type: 'fill', difficulty: 2, category: 'alg',
    point: '去括号与合并同类项',
    stem: '化简：2(3x - 2) - (x - 4)',
    options: null, answer: '5x',
    analysis: '去括号：2(3x-2)=6x-4，-(x-4)=-x+4（括号前是负号，各项都变号）。合并：6x-4-x+4=5x。',
    src: '计算基础专项·整式加减', srcNo: '', score: '', note: '答案经脚本独立验算（代入多组数值核对）。'
  },
  {
    id: 'calc-alg-03', chapterId: '7s3', type: 'fill', difficulty: 2, category: 'alg',
    point: '去括号与合并同类项',
    stem: '化简：-(2a - 3b) + 3(a - b)',
    options: null, answer: 'a',
    analysis: '去括号：-(2a-3b)=-2a+3b，3(a-b)=3a-3b。合并：-2a+3b+3a-3b = a。',
    src: '计算基础专项·整式加减', srcNo: '', score: '', note: '答案经脚本独立验算（代入多组数值核对）。'
  },
  {
    id: 'calc-alg-04', chapterId: '7s3', type: 'fill', difficulty: 3, category: 'alg',
    point: '整式化简求值',
    stem: '先化简，再求值：3x² - 2x + 1 - (2x² - x - 3)，其中 x = -1',
    options: null, answer: '6',
    analysis: '化简：3x²-2x+1-2x²+x+3 = x² - x + 4。当 x=-1 时，原式 = (-1)² - (-1) + 4 = 1 + 1 + 4 = 6。',
    src: '计算基础专项·整式加减', srcNo: '', score: '', note: '化简与求值均经脚本独立验算。'
  },
  {
    id: 'calc-alg-05', chapterId: '7s3', type: 'fill', difficulty: 3, category: 'alg',
    point: '去括号与合并同类项',
    stem: '化简：5(a² - 2ab) - 2(3a² - ab)',
    options: null, answer: '-a² - 8ab',
    analysis: '去括号：5a²-10ab-6a²+2ab。合并：5a²-6a²=-a²，-10ab+2ab=-8ab。所以结果为 -a² - 8ab。',
    src: '计算基础专项·整式加减', srcNo: '', score: '', note: '答案经脚本独立验算（代入多组数值核对）。'
  },

  /* ===== 四、一元一次方程（eq）===== */
  {
    id: 'calc-eq-01', chapterId: '7s5', type: 'fill', difficulty: 1, category: 'eq',
    point: '解一元一次方程',
    stem: '解方程：3x + 5 = 2x - 1',
    options: null, answer: 'x = -6',
    analysis: '移项，把含 x 的项移到左边，常数项移到右边：3x - 2x = -1 - 5，即 x = -6。',
    src: '计算基础专项·一元一次方程', srcNo: '', score: '', note: '答案经脚本代入原方程验算。'
  },
  {
    id: 'calc-eq-02', chapterId: '7s5', type: 'fill', difficulty: 2, category: 'eq',
    point: '去括号解一元一次方程',
    stem: '解方程：2(x - 1) - 3 = x + 2',
    options: null, answer: 'x = 7',
    analysis: '去括号：2x - 2 - 3 = x + 2，即 2x - 5 = x + 2。移项：2x - x = 2 + 5，得 x = 7。',
    src: '计算基础专项·一元一次方程', srcNo: '', score: '', note: '答案经脚本代入原方程验算。'
  },
  {
    id: 'calc-eq-03', chapterId: '7s5', type: 'fill', difficulty: 3, category: 'eq',
    point: '去分母解一元一次方程',
    stem: '解方程：(x - 1)/2 - (2x + 1)/3 = 1',
    options: null, answer: 'x = -11',
    analysis: '两边同乘 6 去分母：3(x-1) - 2(2x+1) = 6。去括号：3x-3-4x-2=6，即 -x-5=6。解得 -x=11，x=-11。',
    src: '计算基础专项·一元一次方程', srcNo: '', score: '', note: '答案经脚本代入原方程验算。'
  },
  {
    id: 'calc-eq-04', chapterId: '7s5', type: 'fill', difficulty: 2, category: 'eq',
    point: '解一元一次方程',
    stem: '解方程：0.3x - 0.5 = 0.2x + 0.1',
    options: null, answer: 'x = 6',
    analysis: '移项：0.3x - 0.2x = 0.1 + 0.5，即 0.1x = 0.6。两边除以 0.1，得 x = 6。',
    src: '计算基础专项·一元一次方程', srcNo: '', score: '', note: '答案经脚本代入原方程验算。'
  },
  {
    id: 'calc-eq-05', chapterId: '7s5', type: 'fill', difficulty: 3, category: 'eq',
    point: '去分母解一元一次方程',
    stem: '解方程：2 - (x + 2)/3 = (x - 1)/2',
    options: null, answer: 'x = 11/5',
    analysis: '两边同乘 6：12 - 2(x+2) = 3(x-1)。去括号：12-2x-4 = 3x-3，即 8-2x = 3x-3。移项：8+3 = 3x+2x，11 = 5x，得 x = 11/5。',
    src: '计算基础专项·一元一次方程', srcNo: '', score: '', note: '答案经脚本代入原方程验算。'
  },

  /* ===== 五、幂的运算（power）===== */
  {
    id: 'calc-power-01', chapterId: '7x1', type: 'fill', difficulty: 1, category: 'power',
    point: '同底数幂的乘法',
    stem: '计算：a³ · a⁴',
    options: null, answer: 'a⁷',
    analysis: '同底数幂相乘，底数不变，指数相加：a³·a⁴ = a^(3+4) = a⁷。',
    src: '计算基础专项·幂的运算', srcNo: '', score: '', note: '答案经脚本按幂运算法则验算。'
  },
  {
    id: 'calc-power-02', chapterId: '7x1', type: 'fill', difficulty: 2, category: 'power',
    point: '幂的乘方',
    stem: '计算：(a³)⁴',
    options: null, answer: 'a¹²',
    analysis: '幂的乘方，底数不变，指数相乘：(a³)⁴ = a^(3×4) = a¹²。注意与同底数幂相乘（指数相加）区分。',
    src: '计算基础专项·幂的运算', srcNo: '', score: '', note: '答案经脚本按幂运算法则验算。'
  },
  {
    id: 'calc-power-03', chapterId: '7x1', type: 'fill', difficulty: 2, category: 'power',
    point: '积的乘方',
    stem: '计算：(2a²b)³',
    options: null, answer: '8a⁶b³',
    analysis: '积的乘方，把每个因式分别乘方：2³·(a²)³·b³ = 8·a⁶·b³ = 8a⁶b³。',
    src: '计算基础专项·幂的运算', srcNo: '', score: '', note: '答案经脚本按幂运算法则验算。'
  },
  {
    id: 'calc-power-04', chapterId: '7x1', type: 'fill', difficulty: 2, category: 'power',
    point: '同底数幂的除法',
    stem: '计算：a⁸ ÷ a³（a ≠ 0）',
    options: null, answer: 'a⁵',
    analysis: '同底数幂相除，底数不变，指数相减：a⁸ ÷ a³ = a^(8-3) = a⁵。',
    src: '计算基础专项·幂的运算', srcNo: '', score: '', note: '答案经脚本按幂运算法则验算。'
  },
  {
    id: 'calc-power-05', chapterId: '7x1', type: 'fill', difficulty: 3, category: 'power',
    point: '积的乘方与符号',
    stem: '计算：(-2x²)³',
    options: null, answer: '-8x⁶',
    analysis: '把负号看作因数 -1：(-2)³·(x²)³ = -8·x⁶ = -8x⁶。奇次幂保留负号。',
    src: '计算基础专项·幂的运算', srcNo: '', score: '', note: '答案经脚本按幂运算法则验算。'
  },

  /* ===== 六、整式乘法与乘法公式（mul）===== */
  {
    id: 'calc-mul-01', chapterId: '7x1', type: 'fill', difficulty: 1, category: 'mul',
    point: '多项式乘多项式',
    stem: '计算：(x + 3)(x - 2)',
    options: null, answer: 'x² + x - 6',
    analysis: '逐项相乘：x·x + x·(-2) + 3·x + 3·(-2) = x² - 2x + 3x - 6 = x² + x - 6。',
    src: '计算基础专项·整式乘法', srcNo: '', score: '', note: '答案经脚本独立验算（代入多组数值核对）。'
  },
  {
    id: 'calc-mul-02', chapterId: '7x1', type: 'fill', difficulty: 2, category: 'mul',
    point: '多项式乘多项式',
    stem: '计算：(2x - 1)(x + 4)',
    options: null, answer: '2x² + 7x - 4',
    analysis: '逐项相乘：2x·x + 2x·4 + (-1)·x + (-1)·4 = 2x² + 8x - x - 4 = 2x² + 7x - 4。',
    src: '计算基础专项·整式乘法', srcNo: '', score: '', note: '答案经脚本独立验算（代入多组数值核对）。'
  },
  {
    id: 'calc-mul-03', chapterId: '7x1', type: 'fill', difficulty: 2, category: 'mul',
    point: '完全平方公式',
    stem: '计算：(x - 5)²',
    options: null, answer: 'x² - 10x + 25',
    analysis: '用完全平方公式 (a-b)² = a² - 2ab + b²：x² - 2·x·5 + 5² = x² - 10x + 25。',
    src: '计算基础专项·整式乘法', srcNo: '', score: '', note: '答案经脚本独立验算（代入多组数值核对）。'
  },
  {
    id: 'calc-mul-04', chapterId: '7x1', type: 'fill', difficulty: 2, category: 'mul',
    point: '平方差公式',
    stem: '计算：(2a + b)(2a - b)',
    options: null, answer: '4a² - b²',
    analysis: '用平方差公式 (m+n)(m-n) = m² - n²，这里 m=2a，n=b：(2a)² - b² = 4a² - b²。',
    src: '计算基础专项·整式乘法', srcNo: '', score: '', note: '答案经脚本独立验算（代入多组数值核对）。'
  },
  {
    id: 'calc-mul-05', chapterId: '7x1', type: 'fill', difficulty: 3, category: 'mul',
    point: '完全平方公式',
    stem: '计算：(3x - 2)²',
    options: null, answer: '9x² - 12x + 4',
    analysis: '用完全平方公式 (a-b)² = a² - 2ab + b²：(3x)² - 2·3x·2 + 2² = 9x² - 12x + 4。',
    src: '计算基础专项·整式乘法', srcNo: '', score: '', note: '答案经脚本独立验算（代入多组数值核对）。'
  }
];

const CALC_QUESTIONS = CALC_QUESTIONS_RAW.map(function (row) {
  return {
    id: row.id, chapterId: row.chapterId, type: row.type, difficulty: row.difficulty,
    point: row.point, stem: row.stem, options: row.options, answer: row.answer,
    analysis: row.analysis, category: row.category,
    src: row.src, srcNo: row.srcNo, score: row.score, note: row.note,
    diagram: null
  };
});

// 六大类元数据，供"计算专项"入口筛选使用
const CALC_CATEGORIES = [
  { id: 'rat', name: '有理数运算', desc: '正负号、四则混合运算、运算顺序' },
  { id: 'sign', name: '乘方与符号', desc: '(-a)ⁿ 与 -aⁿ 的区别、符号判定' },
  { id: 'alg', name: '整式加减', desc: '去括号、合并同类项、化简求值' },
  { id: 'eq', name: '一元一次方程', desc: '移项、去括号、去分母' },
  { id: 'power', name: '幂的运算', desc: '同底数幂、幂的乘方、积的乘方' },
  { id: 'mul', name: '整式乘法', desc: '多项式乘法与乘法公式' }
];
