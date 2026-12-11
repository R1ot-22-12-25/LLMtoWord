/**
 * MathML 针对 Microsoft Word 兼容性优化器
 *
 * 核心解决 Word 解析 W3C Presentation MathML (如 Temml / KaTeX 输出) 时的五大结构性兼容陷阱：
 * 1. 修复数学函数名后的空白框占位符 (`ln ⬚` / `sin ⬚` / `<m:func><m:e/></m:func>`):
 *    Temml 为 `\ln GE` 等生成 `<mrow><mi>ln</mi><mo>&#x2061;</mo><mspace width="0.1667em"/></mrow>`。
 *    Word MML2OMML 将含 3 个子节点且中间为 `&#x2061;` 的 `<mrow>` 识别为函数应用 (`m:func`)，
 *    而 `<mspace/>` 在 OMML 中无可见文本导致参数槽 `<m:e/>` 为空，Word 因此显示虚线方框 `⬚`。
 *    解法：移除不可见函数应用符 `&#x2061;` / `&#x2062;`，并将正宽 `<mspace/>` 转为 Word 保留空格 `<mtext>&#xa0;</mtext>`。
 *
 * 2. 修复重音符号与上划线 (`\hat{A}`, `\bar{x}`, `\tilde{y}`, `\vec{v}`):
 *    补全 `accent="true"` 使重音贴合字符 (`m:acc`) 而非悬浮上限 (`m:limUpp`)；
 *    将 Temml 的 `\u203E` 上划线规范化为 `\u00AF`，使 Word 转换为原生上划线 (`m:bar`)。
 *
 * 3. 解除单子节点 `<mrow>` 嵌套隔离 (`<mrow><munderover>∑</munderover></mrow>`):
 *    Temml 在块级模式下常把 `\sum` / `\prod` 包裹在独立的 `<mrow>` 内，导致其无法感知紧随其后的被加/被积项。
 *    解法：先自底向上拆解序列容器内冗余的单子节点 `<mrow>` 包裹层，恢复兄弟节点邻接关系。
 *
 * 4. 完整支持全部 N-ary 大型算子 (`∑`, `∏`, `∐`, `∫`~`∳`, `⋂`, `⋃`, `⋀`, `⋁` 等) 的操作数自动封装:
 *    按文档逆序（从最深层/最右侧嵌套算子开始向外）把算子后面的紧邻操作数包装进 `<mrow>`，
 *    同时在关系符、逗号、闭合定界符或顶层二元加减号处自然边界截断，确保嵌套求和/积分结构严谨且彻底消除 `⬚`。
 *
 * 5. 清理纯间距用途 `<mpadded>` (如 `\mathrm{ind}`, `\mathrm{ch}`):
 *    防止 Word 将普通正体函数名不必要地包裹进 `<m:phant>` 幻影框中。
 */

const SEQ_CONTAINERS = new Set(['math', 'mrow', 'mstyle', 'mtd', 'msqrt', 'menclose']);

const NARY_CHARS = new Set([
  '\u222B', '\u222C', '\u222D', '\u222E', '\u222F', '\u2230', '\u2231', '\u2232', '\u2233',
  '\u2211', '\u220F', '\u2210',
  '\u22C0', '\u22C1', '\u22C2', '\u22C3', '\u2229', '\u222A',
  '\u2A00', '\u2A01', '\u2A02', '\u2A04', '\u2A05', '\u2A06'
]);

const ACCENT_CHARS = new Set([
  '^', 'ˆ', '~', '˜', '˙', '¨', '⃗', '→', '←', '↔', '˘', 'ˇ', '´', 'ˋ', '˚',
  '\u02C6', '\u02DA', '\u0300', '\u0301', '\u0302', '\u0303', '\u0304',
  '\u0305', '\u0306', '\u0307', '\u0308', '\u030C', '\u20D6', '\u20D7', '\u20E1'
]);

const RELATION_CHARS = new Set([
  '=', '<', '>', '≤', '≥', '≠', '≈', '≡', '∼', '≃', '∈', '∉', '⊂', '⊆', '⊃', '⊇',
  '→', '⇒', '⇔', '↦', '∝', '≔', ':='
]);

const PUNCTUATION_CHARS = new Set([',', ';']);
const ADDITIVE_CHARS = new Set(['+', '-', '\u2212', '±', '∓']);
const CLOSING_DELIMS = new Set([')', ']', '}', '⟩', '⌉', '⌋', '⟧', '⟫', '⦄']);

function tagOf(el: Element | null): string {
  return el?.tagName?.toLowerCase() || '';
}

function createMathElement(doc: Document, tagName: string): Element {
  const ns = doc.documentElement?.namespaceURI;
  return ns ? doc.createElementNS(ns, tagName) : doc.createElement(tagName);
}

/**
 * 判断 `<msub>/<msubsup>/<munderover>` 等脚本容器的首节点是否为 N-ary 大型算子。
 */
function isNaryContainer(el: Element): boolean {
  if (el.getAttribute('accent') === 'true') return false;
  let cur: Element | null = el.firstElementChild;
  while (cur && (tagOf(cur) === 'mrow' || tagOf(cur) === 'mstyle')) {
    if (cur.children.length !== 1) return false;
    cur = cur.firstElementChild;
  }
  if (!cur || tagOf(cur) !== 'mo') return false;
  return NARY_CHARS.has((cur.textContent || '').trim());
}

export class MathMLOptimizer {
  /**
   * 对 MathML 字符串执行完整的 Word 兼容性 DOM 优化。
   */
  public static optimize(mathmlStr: string): string {
    if (!mathmlStr || !mathmlStr.includes('<math') || typeof DOMParser === 'undefined') {
      return mathmlStr;
    }

    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(mathmlStr, 'application/xml');
      if (doc.querySelector('parsererror')) {
        return mathmlStr;
      }

      this.stripInvisibleOperators(doc);
      this.normalizeSpaces(doc);
      this.unwrapSpacingMpadded(doc);
      this.normalizeAccents(doc);
      this.flattenRedundantMrows(doc);
      this.groupNaryOperands(doc);

      return new XMLSerializer().serializeToString(doc);
    } catch (e) {
      console.warn('MathML 优化异常:', e);
      return mathmlStr;
    }
  }

  /** 移除 `\u2061` (FunctionApplication) 与 `\u2062`~`\u2064` 不可见算符，避免触发空 `<m:func>` */
  private static stripInvisibleOperators(doc: Document): void {
    for (const mo of Array.from(doc.querySelectorAll('mo'))) {
      const raw = mo.textContent || '';
      if (/[\u2061-\u2064]/.test(raw)) {
        const cleaned = raw.replace(/[\u2061-\u2064]/g, '');
        if (cleaned.trim() === '') {
          mo.remove();
        } else {
          mo.textContent = cleaned;
        }
      }
    }
  }

  /** 将正宽度 `<mspace>` 替换为 Word MML2OMML 支持保留的非断行空格 `<mtext>&#xa0;</mtext>` */
  private static normalizeSpaces(doc: Document): void {
    for (const mspace of Array.from(doc.querySelectorAll('mspace'))) {
      const widthAttr = (mspace.getAttribute('width') || '').trim();
      const numVal = parseFloat(widthAttr);
      if (widthAttr && !isNaN(numVal) && numVal > 0) {
        let spaces = '\u00A0';
        if (widthAttr.endsWith('em')) {
          if (numVal >= 1.5) spaces = '\u00A0\u00A0\u00A0\u00A0';
          else if (numVal >= 0.8) spaces = '\u00A0\u00A0';
        }
        const mtext = createMathElement(doc, 'mtext');
        mtext.textContent = spaces;
        mspace.replaceWith(mtext);
      } else {
        mspace.remove();
      }
    }
  }

  /** 解除仅作 CSS 左边距调整的 `<mpadded>`，防止生成多余 `<m:phant>` */
  private static unwrapSpacingMpadded(doc: Document): void {
    for (const mp of Array.from(doc.querySelectorAll('mpadded'))) {
      const hasBoxGeometry =
        mp.hasAttribute('width') ||
        mp.hasAttribute('height') ||
        mp.hasAttribute('depth') ||
        mp.hasAttribute('voffset') ||
        Boolean(mp.querySelector('mphantom'));

      if (!hasBoxGeometry && mp.parentElement) {
        const parent = mp.parentElement;
        for (const child of Array.from(mp.childNodes)) {
          parent.insertBefore(child, mp);
        }
        mp.remove();
      }
    }
  }

  /** 修复重音字符与上划线属性 */
  private static normalizeAccents(doc: Document): void {
    for (const mover of Array.from(doc.querySelectorAll('mover'))) {
      const children = Array.from(mover.children);
      if (children.length < 2 || tagOf(children[1]) !== 'mo') continue;

      const op = children[1];
      const txt = (op.textContent || '').trim();
      const cls = op.getAttribute('class') || '';

      if (txt === '\u203E' || txt === '\u00AF') {
        op.textContent = '\u00AF';
        mover.removeAttribute('accent');
      } else if (
        (ACCENT_CHARS.has(txt) ||
          cls.includes('acc') ||
          cls.includes('hat') ||
          cls.includes('tilde') ||
          cls.includes('vec')) &&
        txt.length <= 1
      ) {
        mover.setAttribute('accent', 'true');
      }
    }
  }

  /** 拆解序列容器内冗余的单子节点 `<mrow>`，使算子直接与后续兄弟节点相邻 */
  private static flattenRedundantMrows(doc: Document): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const mrow of Array.from(doc.querySelectorAll('mrow'))) {
        const parent = mrow.parentElement;
        if (!parent) continue;
        const pTag = tagOf(parent);
        if (!SEQ_CONTAINERS.has(pTag)) continue;

        const prev = mrow.previousElementSibling;
        const soleChild = mrow.children.length === 1 ? mrow.children[0] : null;
        // 保留紧跟在 N-ary 算子后的操作数包装层（除非该层仅包裹另一个 N-ary 算子，如 \sum \sum）
        if (prev && isNaryContainer(prev) && (!soleChild || !isNaryContainer(soleChild))) {
          continue;
        }

        if (mrow.children.length === 0 && pTag !== 'mtd') {
          mrow.remove();
          changed = true;
        } else if (mrow.children.length === 1) {
          mrow.replaceWith(mrow.children[0]);
          changed = true;
        }
      }
    }
  }

  /** 按文档逆序将 N-ary 算子的后续操作数打包为单个 `<mrow>` */
  private static groupNaryOperands(doc: Document): void {
    const candidates = Array.from(
      doc.querySelectorAll('msub, msup, msubsup, munder, mover, munderover')
    ).filter(isNaryContainer);

    for (let i = candidates.length - 1; i >= 0; i--) {
      const node = candidates[i];
      const parent = node.parentElement;
      if (!parent || !SEQ_CONTAINERS.has(tagOf(parent))) continue;

      const siblings = Array.from(parent.children);
      const idx = siblings.indexOf(node);
      const trailing = siblings.slice(idx + 1);
      if (trailing.length === 0) continue;

      const groupNodes: Element[] = [];
      for (const s of trailing) {
        if (tagOf(s) === 'mo') {
          const sTxt = (s.textContent || '').trim();
          const form = s.getAttribute('form');
          const isFence = s.getAttribute('fence') === 'true';
          if (RELATION_CHARS.has(sTxt) || PUNCTUATION_CHARS.has(sTxt)) break;
          if ((isFence && form === 'postfix') || CLOSING_DELIMS.has(sTxt)) break;
          if (groupNodes.length > 0 && ADDITIVE_CHARS.has(sTxt)) break;
        }
        groupNodes.push(s);
      }

      if (groupNodes.length === 0) continue;
      if (groupNodes.length === 1 && tagOf(groupNodes[0]) === 'mrow') continue;

      const mrow = createMathElement(doc, 'mrow');
      node.after(mrow);
      for (const gn of groupNodes) {
        mrow.appendChild(gn);
      }
    }
  }
}
