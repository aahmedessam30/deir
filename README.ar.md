# Deir
<div dir="rtl">

[English](README.md)

شركة ذكاء اصطناعي موظفوها وكلاء ذكاء اصطناعي (AI agents). أنت المدير: تقدّم طلبًا، فيحدد Horus، رئيس الفريق
(chief of staff)، نوعه (ميزة أو إصلاح أو توثيق أو تصميم) ويمرّره على فريق من الوكلاء بأسماء. يبحثون فيه،
ويكتبون الـ spec، ويخططون، ويبنون، ويراجعون الكود، ويختبرونه، ويفحصون الأمان، ويكتبون التوثيق. أنت توافق عند
كل بوابة وأنت من يعمل merge. كل مشروع git repo، والـ stack الخاص به يُكتشف تلقائيًا أو يُقترح عليك لتوافق
عليه. ولوحة تحكم حية، المكتب (Office)، تعرض من يعمل على ماذا. ويعمل مع أدوات البرمجة بالذكاء الاصطناعي التي تستخدمها:
Claude Code أو Codex أو Gemini CLI أو Cursor، أو أي مزيج منها.

**الحالة:** v0.2.0. النواة (core) والـ CLI وhooks الخاصة بـ Claude Code والبوابات ولوحة
التحكم تعمل ومُختبَرة. لم يُشغَّل Deir بعد على ميزة حقيقية من أولها لآخرها مع وكلاء فعليين.

## المتطلبات

- Node.js 24 أو أحدث (مُختبَر على 24 و26)، مع npm
- git
- أداة برمجة بالذكاء الاصطناعي. يدعم Deir أداة [Claude Code](https://claude.com/claude-code) بأكمل تكامل حاليًا
  (الـ hooks والبوابات)، وتعمل معه أيضًا Codex وGemini CLI وCursor وغيرها من أدوات `AGENTS.md`.

## التثبيت

</div>

<div dir="rtl">

لم يُنشر Deir على npm بعد، لذا ثبّته من هذا المستودع:

</div>

```sh
git clone https://github.com/aahmedessam30/deir.git && cd deir
npm ci && npm run build
cd packages/cli && npm link && cd ../..   # puts the `deir` command on your PATH
deir --version
```

<div dir="rtl">

## التشغيل الأول

</div>

```sh
deir service install                           # the dashboard at http://deir.localhost:4417, always on
cd /path/to/your/repo && deir init --project my-app
claude                                         # or the AI coding tool you use
```

<div dir="rtl">

في Claude Code اكتب `/feature "Contact form"`. يسمّي Horus الـ lane، ويشغّل المسار، ويسألك عند كل بوابة.
للتحديث، والتشغيل من نسخة (clone)، وWindows، وكل الخيارات: [دليل التثبيت](docs/install.md).

## التشغيل عبر Docker

تشغّل صورة Docker المكتب في وضع الخادم (حسابات وجلسات) لفريق على خادم VPS أو أي مضيف Docker. ولا تشغّل
الوكلاء: فهؤلاء يبقون على جهاز كل شخص. وكل بياناتها في المجلد `/data`.

</div>

```sh
docker build -t deir . && docker run -d --name deir -p 4417:4417 -v deir-data:/data deir
docker logs deir            # the one-time link that creates the owner account
```

<div dir="rtl">

لاستخدام HTTPS، ضع نطاقك في الملف `Caddyfile` مكان `example.com` ثم شغّل `docker compose up -d --build`؛
فيحصل Caddy على الشهادة بنفسه ([التفاصيل](docs/install.md#run-with-docker)).

## التوثيق (بالإنجليزية)

- [التثبيت والبدء السريع](docs/install.md): كل الخيارات، والتحديث، وWindows
- [كيف يعمل Deir](docs/overview.md): بيئات التشغيل، والـ lanes، والموافقات، والبوابات، والميزانيات
- [المشاريع والـ stacks ومساحات العمل](docs/projects.md): كتالوج الـ stacks، والمشاريع المستقلة، ومستودعات الفرق
- [الجلسات والقفل الثقيل](docs/sessions.md): جلسات متوازية، وخطوة ثقيلة واحدة في كل مرة
- [المهارات والقدرات](docs/skills.md)
- [المكتب ولوحة التحكم](docs/office.md): الخدمة في الخلفية، والوضع المحلي ووضع الخادم، والأدوار
- [افتح المكتب على هاتفك](docs/share.md): `deir share`، اربط هاتفك عبر Tailscale أو شبكة المنزل
- [Deir على هاتفك](docs/phone.md): ثبّت لوحة التحكم كتطبيق، والإشعارات، والأجهزة المتصلة
- [قاعدة البيانات](docs/database.md): SQLite افتراضيًا، أو Postgres أو MySQL بدلًا منها
- [المرجع](docs/reference.md): الأوامر، وبنية المستودع، وقاعدة بيانات الحالة، وما ليس في v0
- [خارطة الطريق](ROADMAP.md) و[سجل التغييرات](CHANGELOG.md)
- [المساهمة](CONTRIBUTING.md)

## الترخيص

MIT

</div>
