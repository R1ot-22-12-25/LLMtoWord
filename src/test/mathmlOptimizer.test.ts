import { describe, it, expect } from 'vitest';
import temml from 'temml';
import { MathMLOptimizer } from '../core/converter/mathmlOptimizer';
import { FormulaConverterEngine } from '../core/converter/engine';

describe('MathMLOptimizer - Word 兼容性优化测试', () => {
  it('应为 \\hat{A}、\\tilde{z}、\\vec{v} 等重音符号补充 accent="true"，并将 \\bar{x} 规范为标准上划线', () => {
    const rawHat = temml.renderToString('\\hat{A}', { xml: true });
    expect(rawHat).not.toContain('accent="true"');
    expect(MathMLOptimizer.optimize(rawHat)).toContain('accent="true"');

    const rawCombo = temml.renderToString('\\hat{y} + \\bar{x} + \\tilde{z} + \\vec{v}', { xml: true });
    const optCombo = MathMLOptimizer.optimize(rawCombo);
    expect(optCombo).toContain('accent="true"');
    expect(optCombo).toContain('\u00AF');
    expect(optCombo).not.toContain('\u203E');
  });

  it('应清除函数名后的不可见符 \\u2061 并保留空格，避免 Word 出现 ln ⬚ / sin ⬚ 虚线方框', () => {
    const formulas = [
      '\\ln GE_{it}',
      '\\sin x + \\cos \\theta',
      '2\\ln(x+1)',
      '\\arg\\max_{\\theta} L(\\theta)',
      '\\log_2 x'
    ];

    for (const f of formulas) {
      const raw = temml.renderToString(f, { displayMode: true, annotate: false });
      const opt = MathMLOptimizer.optimize(raw);
      expect(opt).not.toContain('\u2061');
      expect(opt).not.toContain('&#x2061;');
      expect(opt).not.toContain('<mspace');
    }

    const lnOpt = MathMLOptimizer.optimize(temml.renderToString('\\ln GE_{it}', { displayMode: true }));
    expect(lnOpt).toContain('<mtext>\u00A0</mtext>');
  });

  it('应自动将 \\int 和 \\oint 后方的被积项封装入 <mrow>，消除 Word 空白虚线占位方框', () => {
    const cauchyLatex = '\\oint_{\\gamma}\\frac{f(z)}{(z-a)^{n+1}}\\,dz';
    const rawMml = temml.renderToString(cauchyLatex, { xml: true });

    const optimized = MathMLOptimizer.optimize(rawMml);
    expect(optimized).toContain('<msub');
    expect(optimized).toContain('<mrow>');
    expect(optimized).toMatch(/<\/msub><mrow>/);
  });

  it('应解除 \\sum / \\prod 的孤立 mrow 并封装后续求和项，防止在加号处越界', () => {
    const rawSum = temml.renderToString('\\sum_{j=1}^{n} w_{ij} + \\sum_{k=1}^{6} \\beta_k c_k', {
      displayMode: true,
      annotate: false
    });
    const opt = MathMLOptimizer.optimize(rawSum);

    // 两个 munderover 后面都必须紧跟封装后的 <mrow>，而 '+' 仍在外层
    const naryMatches = opt.match(/<\/munderover><mrow>/g) || [];
    expect(naryMatches.length).toBe(2);
    expect(opt).toContain('</mrow><mo>+</mo><munderover>');
  });

  it('应正确处理双重嵌套求和（\\sum \\gamma_k \\sum w_{ij} 与 \\sum \\sum a_{ij}）且不吞噬右括号', () => {
    const nested = temml.renderToString('\\sum_{k=1}^{6} \\gamma_k \\sum_{j=1}^{n} w_{ij} c_{k,jt} + \\mu_i', {
      displayMode: true
    });
    const optNested = MathMLOptimizer.optimize(nested);
    expect((optNested.match(/<\/munderover><mrow>/g) || []).length).toBe(2);
    expect(optNested).toMatch(/<mo>\+<\/mo><msub><mi>μ<\/mi>/);

    const doubleSum = temml.renderToString('\\sum_{i=1}^n \\sum_{j=1}^m a_{ij}', { displayMode: true });
    const optDouble = MathMLOptimizer.optimize(doubleSum);
    expect((optDouble.match(/<\/munderover><mrow>/g) || []).length).toBe(2);

    const parenSum = temml.renderToString('\\left(\\sum_{i=1}^n x_i\\right) + y', { displayMode: true });
    const optParen = MathMLOptimizer.optimize(parenSum);
    expect(optParen).toContain('</mrow><mo fence="true" form="postfix" stretchy="true">)</mo>');
  });

  it('应满足严格幂等性并端到端正确转换复杂长计量经济学回归方程', async () => {
    const fullLatex =
      '$$\\ln GE_{it} = \\rho \\sum_{j=1}^{n} w_{ij} \\ln GE_{jt} + \\alpha_1 x_{1,it} + \\alpha_2 x_{2,it} + \\alpha_3 x_{3,it} + \\sum_{k=1}^{6} \\beta_k c_{k,it} + \\theta_1 \\sum_{j=1}^{n} w_{ij} x_{1,jt} + \\theta_2 \\sum_{j=1}^{n} w_{ij} x_{2,jt} + \\theta_3 \\sum_{j=1}^{n} w_{ij} x_{3,jt} + \\sum_{k=1}^{6} \\gamma_k \\sum_{j=1}^{n} w_{ij} c_{k,jt} + \\mu_i + \\nu_t + \\varepsilon_{it}$$';

    const res = await FormulaConverterEngine.convert(fullLatex);
    expect(res.success).toBe(true);
    expect(res.mathml).not.toContain('\u2061');
    expect(res.mathml).not.toContain('<mspace');
    // 7 个求和符全部带有紧邻操作数 <mrow>
    expect((res.mathml.match(/<\/munderover><mrow>/g) || []).length).toBe(7);

    // 严格幂等性检查
    const secondPass = MathMLOptimizer.optimize(res.mathml);
    expect(secondPass).toBe(res.mathml);
  });

  it('应正确处理阿蒂亚-辛格指标定理公式中的 \\int_{\\cal M}、\\hat{A} 与 \\mathrm{ind}', () => {
    const atiyahLatex = '\\mathrm{ind}(D)=\\int_{\\cal M}\\hat{A}(TM)\\wedge\\mathrm{ch}(E)';
    const rawMml = temml.renderToString(atiyahLatex, { xml: true });

    const optimized = MathMLOptimizer.optimize(rawMml);
    expect(optimized).toContain('accent="true"');
    expect(optimized).toMatch(/<\/msub><mrow>/);
    expect(optimized).not.toContain('<mpadded');
  });
});
