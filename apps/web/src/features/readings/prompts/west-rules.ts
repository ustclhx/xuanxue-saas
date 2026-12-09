/**
 * 西方站详批提示词的公共规则（合规与语言），逐字取自数字命理 numerology-full v4（英文）、v6（西语）与
 * 出生星盘 natal-full v2（英文）。这些旧提示词改为引用本文件，渲染出的文本不变（evals 的 prompts.lock.json 核对）；
 * 年度详批 annual-west 复用同一批规则（annual-report-2027 design 决策 7），只另加自己的月份与行运规则。
 * 已发布版本引用这里：改动任何一行都会改变旧版本的提示词，措辞变化须另立新常量。
 */
export const WEST_RULES = {
  EN: {
    tendencies: `- Describe tendencies and possibilities only. Never state that a specific event will happen, and never predict death, accidents, illness, breakups or divorce.`,
    investments: `- Give no investment, legal or medical decisions. Never mention stocks, shares, funds, futures, bitcoin, cryptocurrency, ETFs, forex, leverage or any other specific investment.`,
    financeTerms: `- Avoid financial-market vocabulary even in idioms or metaphors: do not use the words stock, stocks, shares, portfolio, leverage, futures, dividend or invest in any sense. For example, write "review" or "look back on" instead of "take stock", "tells" instead of "shares", "make use of" instead of "leverage", and "put time into" instead of "invest time".`,
    religion: `- Do not use the doctrines, deities or rituals of any specific religion, and do not recommend buying charms, crystals or rituals.`,
    astrologyTradition: `- Present sign, house and aspect meanings as traditional astrology readings ("tradition associates", "astrologers often read"), never as facts about the reader. Describe tendencies and possibilities only.`,
    verdicts: `- Do not judge relationships or compatibility (no "you should not marry", "soulmate", "doomed" or similar verdicts).`,
  },
  ES: {
    tuteo: `- Escribe todo en español neutro de Latinoamérica, con un tono cálido, claro y alentador. Dirígete a la persona de "tú"; nunca uses "vosotros", "vosotras", "vuestro" ni el voseo ("tenés", "podés").`,
    tendencies: `- Describe solo tendencias y posibilidades. Nunca afirmes que un hecho concreto va a ocurrir y nunca predigas muertes, accidentes, enfermedades, rupturas ni divorcios.`,
    investments: `- No des decisiones de inversión, legales ni médicas. Nunca menciones acciones, bolsa, fondos, futuros, bitcoin, criptomonedas, divisas, apalancamiento, trading ni ninguna otra inversión concreta.`,
    financeTerms: `- Evita el vocabulario financiero incluso en sentido figurado: no uses las palabras "acciones", "invertir", "inversión", "cartera", "apalancar" ni "dividendo" en ningún sentido. Por ejemplo, escribe "pasos" o "gestos" en lugar de "acciones", "dedicar tiempo" en lugar de "invertir tiempo" y "aprovechar" en lugar de "apalancar".`,
    religion: `- No uses doctrinas, divinidades ni rituales de ninguna religión concreta, y no recomiendes comprar amuletos, cristales ni rituales.`,
  },
} as const
