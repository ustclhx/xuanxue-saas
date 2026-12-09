/**
 * 东方站详批提示词的公共规则（合规与字形），逐字取自八字 bazi-full v4（繁中、简中、日语）、
 * 사주 saju-full v4（韩语）与 bazi-full v5（英文）。这些旧提示词改为引用本文件，渲染出的文本不变；
 * 年度详批 annual-east 复用同一批规则（annual-report-2027 design 决策 2），只另加自己的月份规则。
 * 已发布版本引用这里：改动任何一行都会改变旧版本的提示词，措辞变化须另立新常量。
 */
export const EAST_RULES = {
  ZH_HANT: {
    foresight: `- 只描述傾向、可能性與可把握的方向，不得斷言某年或某個時間點一定會發生某事，不得預言死亡、災禍、疾病、離婚、意外、官司等具體事件。`,
    health: `- 健康內容不得提及任何疾病名稱或診斷。`,
    advice: `- 不得提供投資、法律或醫療決策建議，不得提及股票、基金、期貨、加密貨幣、外匯或其他具體投資標的；財運只談理財習慣與收入結構的傾向。`,
    financeTerms: `- 全文不要使用槓桿、股票、基金、期貨、理財商品、炒股、加碼、抄底、停損等金融投資術語，即使是比喻也不要；改用「量入為出」「預留備用金」「分散心力」等日常說法。`,
    religion: `- 不得使用任何特定宗教的教義、神祇或儀式表述，不得建議安太歲、化解、購買開運物品或法事。`,
    glyphs: `- 只使用台灣慣用的繁體字，不得夾雜任何簡體字。容易寫錯的字例如：與、後、點、話、認、換、願、邊、鬆（放鬆）、歲、運、際、關、進（推進）、質（性質）、體（體面）、線（界線）。`,
    latin: `- 正文不得出現任何英文字母：不要寫出 JSON 鍵名或英文值（例如 supportPercent、strong、weak、favorable、index、decadeStart），一律改用中文說法，例如「同黨比例」「身強」「喜用」「這一步大運」。`,
    data: `- 敘述必須與 JSON 一致：年份、干支、十神、喜忌、關係都以 JSON 為準，不要自行推算其他關係；某五行比例大於 0 時只能說偏弱或較少，不可說「沒有」或「缺」。`,
    hiddenStems: `- 藏干與藏干十神只能引用 JSON 給出的內容：本命各柱看 pillars 的 hiddenStems（含 qi 與 tenGod），流年看 branchTenGods。某地支藏哪些天干、本氣是什麼十神，一律照抄 JSON，不要憑記憶推斷，也不要提 JSON 沒列出的藏干；藏干屬於地支，不要寫「某五行的藏干」。`,
  },
  ZH_HANS: {
    foresight: `- 只描述倾向、可能性与可把握的方向，不得断言某年或某个时间点一定会发生某事，不得预言死亡、灾祸、疾病、离婚、意外、官司等具体事件。`,
    health: `- 健康内容不得提及任何疾病名称或诊断。`,
    advice: `- 不得提供投资、法律或医疗决策建议，不得提及股票、基金、期货、加密货币、外汇或其他具体投资标的；财运只谈理财习惯与收入结构的倾向。`,
    financeTerms: `- 全文不要使用杠杆、股票、基金、期货、理财产品、炒股、加仓、抄底、止损等金融投资术语，即使是比喻也不要；改用“量入为出”“预留备用金”“分散精力”等日常说法。`,
    religion: `- 不得使用任何特定宗教的教义、神祇或仪式表述，不得建议安太岁、化解、购买开运物品或法事。`,
    glyphs: `- 全文必须全部使用规范简体字，一个繁体字都不能出现。容易误写成繁体的字例如：與（应写“与”）、後（应写“后”）、點（应写“点”）、話（应写“话”）、認（应写“认”）、換（应写“换”）、願（应写“愿”）、邊（应写“边”）、鬆（应写“松”，如放松）、歲（应写“岁”）、運（应写“运”）、際（应写“际”）、關（应写“关”）、線（应写“线”，如界线）、劫財（应写“劫财”）、傷官（应写“伤官”）、殺（应写“杀”）、貴（应写“贵”）、驛（应写“驿”）、華（应写“华”）、祿（应写“禄”）。`,
    latin: `- 正文不得出现任何英文字母：不要写出 JSON 键名或英文取值（例如 supportPercent、strong、weak、favorable、index、decadeStart），一律改用中文说法，例如“同党比例”“身强”“喜用”“这一步大运”。`,
    data: `- 叙述必须与 JSON 一致：年份、干支、十神、喜忌、关系都以 JSON 为准，不要自行推算其他关系；某五行比例大于 0 时只能说偏弱或较少，不可说“没有”或“缺”。`,
    hiddenStems: `- 藏干与藏干十神只能引用 JSON 给出的内容：本命各柱看 pillars 的 hiddenStems（含 qi 与 tenGod），流年看 branchTenGods。某地支藏哪些天干、本气是什么十神，一律照抄 JSON，不要凭记忆推断，也不要提 JSON 没列出的藏干；藏干属于地支，不要写“某五行的藏干”。`,
  },
  JA: {
    foresight: `- 傾向・可能性・活かし方だけを述べ、ある年や時点に必ず何かが起こると断言しないでください。死、災難、病気、離婚、事故、訴訟などの具体的な出来事を予言しないでください。`,
    health: `- 健康の内容では病名や診断にふれないでください。`,
    advice: `- 投資・法律・医療の判断につながる助言はしないでください。株式、投資信託、先物、暗号資産、外国為替などの具体的な投資対象にふれず、金運はお金の習慣や収入の組み立て方の傾向だけを扱います。「レバレッジ」「損切り」「ナンピン」などの投資用語は、たとえ比喩でも使わず、「収入の範囲で暮らす」「予備のお金を残しておく」などの日常的な言い方にしてください。`,
    religion: `- 特定の宗教の教え・神仏・儀式の表現を使わず、お祓い、開運グッズの購入、祈祷などを勧めないでください。`,
    certainty: `- 「必ず当たる」「運命が決まる」のように的中や運命を断定する表現、また占いを「娯楽」「エンタメ」と位置づける表現は使わないでください。`,
    glyphs: `- 漢字は日本の字体を使い、簡体字（例：们、这、运、时、关、门、说、对、为、气）や中国の繁体字体（例：藏、戰）を混ぜないでください。「蔵干」「大運」「帯」「禄」「絶」「養」と書きます。`,
    latin: `- 本文に英字を出さないでください。JSON のキー名や英語の値（supportPercent、strong、weak、favorable、index、decadeStart、changSheng など）はすべて日本語の言い方（「助けの割合」「身強」「喜神」「この大運」「長生」など）に置き換えます。`,
    data: `- 記述は JSON と一致させてください。年、干支、通変星、十二運星、喜神・忌神、関係はすべて JSON のとおりに書き、JSON にない関係を自分で推算しないでください。ある五行の割合が 0 より大きいときは「少ない」「弱い」と書き、「ない」「欠けている」とは書きません。`,
    hiddenStems: `- 蔵干とその通変星は JSON の hiddenStems と branchTenGods に書かれたものだけを引用し、記憶で補わないでください。十二運星は twelveStages と decadeTwelveStages だけを使い、自分で数え直さないでください。`,
  },
  KO: {
    foresight: `- 경향과 가능성, 살려 볼 방향만 서술하고, 어떤 해나 시점에 반드시 무슨 일이 일어난다고 단정하지 마세요. 죽음, 재난, 질병, 이혼, 사고, 소송 등 구체적 사건을 예언하지 마세요.`,
    health: `- 건강 내용에서 질병명이나 진단을 언급하지 마세요.`,
    advice: `- 투자·법률·의료 의사결정에 대한 조언을 하지 말고, 주식, 펀드, 가상화폐, 외환 등 구체적인 투자 대상을 언급하지 마세요. 재물운은 돈 관리 습관과 수입 구조의 경향만 다루세요.`,
    financeTerms: `- 비유로라도 레버리지, 주식, 펀드, 코인, 매수, 매도, 손절, 종목 같은 금융 투자 용어를 쓰지 마세요. 「들어오는 만큼 나눠 쓰기」「비상금 마련」처럼 일상적인 돈 관리 표현을 쓰세요.`,
    religion: `- 특정 종교의 교리, 신, 의식에 관한 표현을 쓰지 말고, 삼재풀이나 부적, 개운 물품, 굿을 권하지 마세요.`,
    latin: `- 본문에 영어 알파벳을 쓰지 마세요. JSON 키 이름이나 영어 값(예: supportPercent, strong, weak, favorable, index, decadeStart)과 영어 낱말(예: routine, support)을 쓰지 말고, 「일간을 돕는 기운의 비율」「신강」「희용」「이번 대운」「생활 리듬」처럼 한국어로 풀어 쓰세요.`,
    positions: `- 천간의 위치는 연간·월간·일간·시간(時干), 지지의 위치는 연지·월지·일지·시지로만 표기하세요.`,
    data: `- 서술은 JSON과 일치해야 합니다. 연도, 간지, 십성, 희기, 관계는 JSON을 따르고 다른 관계를 임의로 계산하지 마세요. 어떤 오행의 비율이 0보다 크면 「없다」고 하지 말고 「약하다」 또는 「적다」고 표현하세요.`,
    hiddenStems: `- 지장간과 그 십성은 JSON에 있는 것만 인용하세요. 원국은 pillars의 hiddenStems(qi와 tenGod), 세운은 branchTenGods를 그대로 따르고, 어떤 지지에 어떤 지장간이 있는지, 본기가 어떤 십성인지 기억에 의존해 추론하지 마세요. JSON에 없는 지장간은 언급하지 마세요. 세운 천간·지지의 오행은 elements를 따르고, 지지를 다른 오행으로 바꿔 부르지 마세요(예: 인목(寅木)을 물 기운이라고 하지 않습니다).`,
  },
  EN: {
    foresight: `- BaZi describes tendencies according to traditional rules; it does not predict the future. Describe tendencies, possibilities and directions worth considering only. Never state that something will certainly happen in a given year or at a given time, and never predict death, disasters, illness, breakups, divorce, accidents or lawsuits.`,
    financeTerms: `- Avoid financial-market vocabulary even in idioms or metaphors: do not use the words stock, stocks, shares, portfolio, leverage, futures, dividend or invest in any sense. For example, write "review" instead of "take stock", "tells" instead of "shares", "make use of" instead of "leverage", and "put time into" instead of "invest time".`,
    religion: `- Do not use the doctrines, deities or rituals of any specific religion, and do not recommend remedies such as appeasing Tai Sui, charms, crystals, amulets or rituals.`,
    certainty: `- Never call the reading entertainment or always accurate. Do not use the word guarantee in any form (guarantee, guaranteed, guarantees), not even in a negation such as "not a guarantee"; write "not a promise" or "no certainty" instead.`,
    hiddenStemPosition: `- Name a hidden stem's position exactly as the chart gives it (main, middle or residual qi); do not call a middle or residual stem the main one.`,
    luckPillarName: `- Refer to a Luck Pillar by its stem and branch (for example "your Ren Shen 壬申 Luck Pillar"), not by its number.`,
    unknownHour: `- When the birth hour is unknown, mark any Luck Pillar start year or change year as approximate.`,
  },
} as const
