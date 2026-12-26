# Arcanumber 年度牌计算器 · 事项 419

设计师于 2026-12-26 按设计规范 §6.2、§6.3、§8.2 确认英西双语设计稿。访客页 /tarot-year-card-calculator 和 /es/calculadora-arcano-del-ano 共用一种布局。新页面沿用 Personal Year 版式和西方站现有组件，无新增视觉方向，未动首页及注册、生成、付费墙或结账。确认范围为本地设计稿，产品页面另按 §8.4 验收。

## 打开与取图

整目录保留，直接打开任意 HTML，不依赖网络。优先看 EN390ResultLight.html、ES390BrowseLight.html 和 ES1440ResultDark.html。画板宽度固定上限，切换设备用相应文件。页头页脚为原稿外壳示意，正文链接标注产品路径，本地不另建目标页。

已按 shots.tsv 在 Ego Lite 以 100% 缩放、1 倍像素比取图。初始视口为 390 × 844（触屏模拟）、768 × 1024、1440 × 1000，保持原宽截取整页，PNG 与 HTML 同名。设计师已逐张查看 28 张 PNG，未见横滚、裁切、遮挡或破图。西语长牌名在 390 全宽选择器与 768 双栏布局均能完整显示。

## 矩阵与行为

每种语言 14 块。390、1440 均含 Empty 与 Result 深浅，另有 390 Error 深浅、Browse 浅、Lovers 深、Same 浅和 768 Result 浅。同步计算，无加载态。

- Empty 不预填生日或显示结果、结果导流。先查 6 号。出生月和日按 3:2 排，年份默认 2027，可快捷改 2026，或选 1900–2100。Error 用 2 月 31 日，保留输入，字段下方文字指出改法。允许 2 月 29 日。
- Result 用 7 月 15 日、2027 年。7 + 15 + 2027 = 2049，2 + 0 + 4 + 9 = 15。单张 The Devil，另法 6 The Lovers。Lovers 用 1 月 3 日、2027 年，主 6 另 15。Same 用 1 月 1 日、2026 年，两法同为 12，省略次操作，报告仍为 2027。
- 桌面图宽 128，右侧按年份与牌号、牌名、逐步算式、短解读、次操作排列。手机图宽 80，与右侧标题并列，其余通栏。原图高度自动，22 对应 major-00。结果外紧跟 YearlyForecastLead 行内文字，不加卡片。
- 查阅区全宽选择器始终显示编号和当地牌名，窄屏上、下一张另排一行。计算后选中主牌，点 Destiny Matrix 将焦点移至查阅标题并切到另一张。Browse 英文查 6、西语查 10，个人结果仍为 15，可一键回个人牌。首尾循环，切换均不改网址。22 段都写入 HTML，产品端服务端输出。画板以本地示例短文演示排版，实际解读与文案由产品组定稿。
- 查阅后固定展示 The Lovers 独立 H2，首句回应担忧，再谈关系、取舍、数字命理差异与年度报告。随后是两算法和 FAQ。报告在正文及结果中均使用 inline_cta。

## 复用与检查

- docs/design/prototypes/content-growth-v2-batch2/PersonalYear.dc.html:23–55、69–76、99–125、139–149。沿用原稿 site.css、pages.css、HdrWest 与 FtrWest 外壳。表单按 apps/web/src/features/west-content/personal-year/pages.tsx:252–298、460–485 和 features/tools/form.tsx:83–85、177–200 现行 ToolForm、SelectField、TextField、FieldError，样张用本地可展开控件模拟。原牌义索引 features/tools/tarot/index-page.tsx:20–21 是分组链接，查阅用现有选择器样式。
- apps/web/src/features/west-content/yearly-forecast/lead.tsx:46–68 和 paths.ts:9–26。牌面沿用 apps/web/public/tarot/major-*-240.webp，牌名来自 packages/tarot/src/data/{en,es}.ts，图源规则见 features/tools/tarot/card.tsx:16、86–90。字体来自本机 @fontsource/manrope 5.3.0，附许可。apps/web/src/styles/brand.css:102–129、219–230、433–461 与原稿西方站主题，无新增 token。
- 已静态核对每板唯一 H1、22 段及当前项、结果图张数、两种报告位置、另法条件、资源和三个算例。深浅错误文字对表单背景分别为 7.07:1 和 5.76:1。离线稿实测覆盖另法跳转、切牌与返回、首尾循环、同牌省略、22 号牌及闰日。
- 月、日分别标错，焦点到首个错项。仅缺月时保留有效日，2 月 31 日仅标日，重新提交有效日期后清除错误。取图后修正了离线稿缺月时误标日的逻辑，英西语各 10 组模拟提交已通过。未在浏览器复测此修正，28 张初始画面不受影响。
- 实页使用现有选择器，空月份按占位文字样式显示。触屏表单、查牌按钮和各选项至少 44px 高。面包屑短词只要求纵向热区达 44px。示意外壳的标志高 30px，英文 Dark 宽约 43px，实页沿用公共组件并复核触控范围。
- 实页验收补看英西语手机和桌面深浅色空态、报错、主牌为 6 和两法不同的结果。复核缺月与非法日、真实下拉菜单及键盘焦点、软键盘遮挡、报告跳转、两条语言路由和服务端 22 段全文。离线稿未覆盖这些实页与真机检查。
