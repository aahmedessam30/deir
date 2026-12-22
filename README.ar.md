# Deir
<div dir="rtl">

[English](README.md)

شركة ذكاء اصطناعي موظفوها وكلاء ذكاء اصطناعي (AI agents). أنت المدير: تقدّم طلبًا، فيحدد Horus، رئيس الفريق
(chief of staff)، نوعه (ميزة أو إصلاح أو توثيق أو تصميم) ويمرّره على فريق من الوكلاء بأسماء. يبحثون فيه،
ويكتبون الـ spec، ويخططون، ويبنون، ويراجعون الكود، ويختبرونه، ويفحصون الأمان، ويكتبون التوثيق. أنت توافق عند
كل بوابة وأنت من يعمل merge. كل مشروع git repo، والـ stack الخاص به يُكتشف تلقائيًا أو يُقترح عليك لتوافق
عليه. ولوحة تحكم حية، المكتب (Office)، تعرض من يعمل على ماذا. ويعمل مع أدوات البرمجة بالذكاء الاصطناعي التي تستخدمها:
Claude Code أو Codex أو Gemini CLI أو Cursor، أو أي مزيج منها.

**الحالة:** v0، في الطريق إلى v0.1.0. النواة (core) والـ CLI وhooks الخاصة بـ Claude Code والبوابات ولوحة
التحكم تعمل ومُختبَرة. لم يُشغَّل Deir بعد على ميزة حقيقية من أولها لآخرها مع وكلاء فعليين.

## المتطلبات

- Node.js 22.13 أو أحدث، مع npm
- git
- أداة برمجة بالذكاء الاصطناعي: [Claude Code](https://claude.com/claude-code) (أكمل تكامل حاليًا، مع الـ hooks
  والبوابات)، أو Codex أو Gemini CLI أو Cursor أو غيرها من أدوات `AGENTS.md`، وحدها أو معًا.

## التثبيت

Deir ليس على npm بعد، فيعمل من نسخة (clone):

</div>

```sh
git clone <repo-url> deir && cd deir
npm install
npm run build
cd packages/cli && npm link && cd ../..   # puts `deir` on your PATH
deir service install                      # the office starts now and at every sign-in (no admin)
```

<div dir="rtl">

## التشغيل

</div>

```sh
deir office                               # opens the dashboard at http://deir.localhost:4417
cd /path/to/your/project                  # a git repo
deir init --company northwind --project willow-studio --name "Willow Studio"
deir skills install                       # shows the skills its agents need; add --yes to install them
claude                                    # Horus starts
```

<div dir="rtl">

في Claude Code اكتب `/feature "Contact form with WhatsApp button"`. يسمّي Horus الـ lane، ويشغّل المسار، ويسألك
عند كل بوابة.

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
- [المرجع](docs/reference.md): الأوامر، وبنية المستودع، وقاعدة بيانات الحالة، وما ليس في v0
- [خارطة الطريق](ROADMAP.md) و[سجل التغييرات](CHANGELOG.md)
- [المساهمة](CONTRIBUTING.md)

## الترخيص

MIT

</div>
