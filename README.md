# Puter على Railway ☁️

مشروع جاهز للتشغيل على [Railway](https://railway.app) يشغّل [Puter](https://github.com/HeyPuter/puter) (نظام التشغيل السحابي مفتوح المصدر) على رابط واحد، مع دمج تطبيقات [مشروع Everything](https://github.com/HeyPuter/everything) (Excel/Word/PowerPoint/Photoshop وبقية البدائل المفتوحة المصدر) داخل مكتبة التطبيقات.

## ماذا يفعل هذا المشروع؟

حاوية واحدة (single service) على Railway تعمل كالتالي عند كل إقلاع:

1. **توليد الإعدادات تلقائيًا** — يكتب `config.json` بدومين Railway الحقيقي (`RAILWAY_PUBLIC_DOMAIN`)، ويولّد مفاتيح توقيع الجلسات مرة واحدة ويحفظها في `/data` حتى لا تنفصل الجلسات عند إعادة النشر.
2. **إقلاع Puter** — بقاعدة بيانات SQLite ومخزن ملفات متوافق مع S3 (محاكاة داخلية) — **بدون أي خدمات خارجية** (لا MySQL ولا Redis ولا S3 حقيقي).
3. **إنشاء حسابك تلقائيًا** — Puter يصنع مستخدم `admin` داخلي بكلمة سر مؤقتة؛ المشروع يلتقطها من السجلات ثم ينشئ حساب **`RTQ_67`** بكلمة السر **`@ROblox2011`** ويرفّعه إلى مجموعة الأدمن. (لا يوجد بريد حقيقي في الإعداد — يستخدم `rtq_67@puter.local` كمُعرّف، ويمكن تغييره بمتغيرات البيئة.)
4. **دمج تطبيقات Everything** — يسجّل **47 تطبيقًا** (بأيقوناتها وأوصافها وتصنيفاتها) في مكتبة التطبيقات: Spreadsheet وDocuments وPresentation وWhiteboard وPDF وNotes وPhoto Studio وCAD وChess وغيرها. عند فتح أي تطبيق من سطح المكتب، يمرّر Puter عنوان API الخاص بسيرفرك داخل رابط التشغيل، فيتصل التطبيق **بحسابك وملفاتك على سيرفر أنت** — ليس puter.com.
5. **بروكسي دومين واحد** — Puter يعتمد على النطاقات الفرعية (`api.example.com`)، وRailway لا يوفر wildcard على `*.up.railway.app`. لذلك يعمل داخل الحاوية بروكسي صغير يحوّل مسار `/api/*` إلى نفس السيرفر بترويسة `api.<domain>` — فيشتغل كل شيء (الواجهة + تسجيل الدخول + الملفات + WebSocket) من الرابط الواحد الذي يعطيك إياه Railway.

## النشر على Railway (5 دقائق)

### الطريقة الأولى: من GitHub

1. ارفع محتويات هذا المجلد إلى مستودع GitHub خاص بك.
2. في Railway: **New Project → Deploy from GitHub repo** واختر المستودع — سيكتشف `Dockerfile` و`railway.json` تلقائيًا.
3. بعد أول build: افتح الخدمة → **Settings → Networking → Generate Domain** — سيعطيك رابطًا مثل `puter-production-xxxx.up.railway.app`.
4. **أعد النشر مرة واحدة** (Deploy → Redeploy) بعد توليد الدومين، حتى تلتقط الإعدادات دومينك الحقيقي (`RAILWAY_PUBLIC_DOMAIN` غير متاح قبل توليد الدومين).
5. افتح الرابط وسجّل الدخول بحسابك `RTQ_67` / `@ROblox2011`.

### الطريقة الثانية: Railway CLI

```bash
npm i -g @railway/cli
railway login
railway init                 # داخل هذا المجلد
railway up                   # يبني وينشر
railway domain               # يولّد الدومين
railway redeploy             # مرة أخيرة لالتقاط الدومين
```

### حفظ البيانات (مستوى مقترح)

بلا خطوة إضافية، الملفات تُحفظ على قرص الحاوية وتُمسح مع كل نشر جديد. للاحتفاظ الدائم بالبيانات:

- Railway → الخدمة → **Volumes** → أضف Volume بنقطة تحميل **`/data`**.

سيتخزن هناك: قاعدة البيانات (`puter.sqlite`)، الملفات المرفوعة، ومفاتيح التوقيع.

## متغيرات البيئة

| المتغير | الافتراضي | الوصف |
| --- | --- | --- |
| `ADMIN_USERNAME` | `RTQ_67` | الحساب الذي يُنشأ عند أول إقلاع |
| `ADMIN_PASSWORD` | `@ROblox2011` | كلمة سر الحساب |
| `ADMIN_EMAIL` | `rtq_67@puter.local` | البريد المعروض (لا يُرسل منه شيء) |
| `PUTER_DOMAIN` | من Railway تلقائيًا | أضعه فقط لو ربطت دومينًا مخصصًا |
| `PUTER_PROTOCOL` | `https` | غيّره إلى `http` للتشغيل المحلي |
| `PUTER_PUB_PORT` | `443` | منفذ الواجهة العلني (المحلي: `4100`) |
| `PUTER_INTERNAL_PORT` | `4200` | منفذ Puter داخل الحاوية |

المفاتيح الحساسة (`jwt_secret_v2` وغيره) تُولَّد تلقائيًا وتُحفظ في `/data/puter-secrets.json`.

## التشغيل المحلي

```bash
docker compose up --build
# ثم افتح: http://puter.localhost:4100
```

يشتغل بنفس الآلية تمامًا (دومين `puter.localhost`، نفس الحساب، نفس التطبيقات).

## حسابات الدخول

| الحساب | كلمة السر | ملاحظة |
| --- | --- | --- |
| `RTQ_67` | `@ROblox2011` | حسابك الرئيسي — عضو في مجموعة الأدمن |
| `admin` | مؤقت ويُطبع في السجلات | يُنشأ بـ Puter نفسه؛ `docker logs` أو سجلات Railway يعرضونه حتى تغيّر كلمة السر |

> ⚠️ **الأمان**: كلمة السر مكتوبة نصًا صريحًا في `docker-compose.yml` و`.env.example` وبافتراضيات `orchestrator.js` بناءً على طلب صاحب المشروع. على Railway ضعها في **Variables** بدل الاعتماد على الافتراضي، وغيّرها لاحقًا من إعدادات الحساب داخل Puter.

## التطبيقات المدمجة (47 تطبيقًا من Everything)

تظهر في مكتبة التطبيقات (قائمة Start / App Library) مصنفة كالتالي:

- **Office (7)**: Spreadsheet، Documents، Presentation، Whiteboard، PDF، Notes، Records
- **Collaboration (6)**: Meetings، Teamchat، Email، Contacts، Calendar، Signatures
- **Creative Tools (6)**: Photo Studio، Video Studio، Vector Studio، Audio Studio، Music Studio، 3D Studio
- **Engineering (4)**: CAD، Parametric، Circuits، Building Design
- **Productivity (3)**: Tasks، Projects، Wiki
- **Finance (4)**: Accounting، Invoicing، Cap Table + Surveys
- **Business (11)**: CRM، Help Desk، Contracts، POS، Inventory، Hiring، Shifts وغيرها
- **Developer Tools (1)**: API Client
- **Games (5)**: Chess، Backgammon، Checkers، Solitaire، Sudoku

### كيف تعمل عمليًا؟

كل تطبيق مُسجّل في قاعدة بيانات سيرفرك بعنوان تشغيله الرسمي. عند إطلاقه من سطح المكتب، يضيف Puter معامل `puter.api_origin` لرابط الـ iframe، فتتحدث التطبيقات مع **سيرفرك أنت**: تسجيل الدخول يتم عبر نافذة سطح المكتب نفسها، والملفات المحفوظة تذهب إلى `/data` على Railway، وKV والصلاحيات كلها محلية. (تطبيقات مثل Chess بميزة اللعب الأونلاين تعتمد على خدمات اللاعبين الخاصة بها، والميزات الذكية تعتمد على مزودي AI الذين تضيف مفاتيحهم في الإعدادات.)

> ملاحظة عن مصدر المشروع: مستودع Everything يحتوي **مصادر** التطبيقات (1.9GB) وليست نسخًا مبنية، وبناء 51 تطبيقًا داخل خدمة Railway الواحدة غير ممكن عمليًا (زمن بناء وحجم). لذلك تُشغَّل التطبيقات من نسخها الرسمية المنشورة بينما تعمل بياناتها على سيرفرك. ثلاثة تطبيقات (`expense`، `assets`، `property-management`) وبناء `builder` ليس لها نسخ منشورة بعد فلم تُسجّل.

## البنية التقنية

```
المتصفح ──> Railway (xxx.up.railway.app:443)
              │
              ▼
        proxy.js :4100            ← منفذ Railway العلني
        │  /api/*  ──► Host: api.<domain>  ─┐
        │  /*      ──► Host: <domain>       │
        ▼                                   ▼
        orchestrator ──► puter (node) :4200
                          │  SQLite + fauxqs (S3 داخلي) في /data
                          └─ /builtin/*، /sdk/*، GUI، REST API
```

- `railway/orchestrator.js` — يكتب الإعدادات، يشغّل Puter، يلتقط كلمة سر الأدمن من السجلات، ينشئ الحساب، يرفعه للأدمن، يسجّل التطبيقات، ثم يشغّل البروكسي ويمضي قدامًا.
- `railway/proxy.js` — بروكسي HTTP + WebSocket (يُمرر Upgrade للـ realtime) بدون أي مكتبات خارجية.
- `railway/register-apps.mjs` — إدخال `INSERT OR IGNORE` في جدول `apps` (idempotent، آمن عند كل إقلاع)، ويمكن تشغيله يدويًا: `node railway/register-apps.mjs --db /data/puter.sqlite`.
- `railway/setup-account.mjs` — إنشاء الحساب والتحقق من تسجيل الدخول.
- `railway/apps-manifest.json` — البيانات المولدة من مستودع Everything (الاسم/العنوان/الوصف/التصنيف/الأيقونة/الرابط).

## استكشاف الأخطاء

- **أول إقلاع بطيء (1–3 دقائق)**: طبيعي — يُطبَّق مخطط قاعدة البيانات ويُزرع التطبيق الافتراضي. الـ healthcheck مسماح له 300 ثانية.
- **الحساب لم يُنشأ**: ابحث في سجلات Railway عن `[setup-account]`. أي رسالة `signup returned 4xx` تعني مشكلة في البيانات — راجع المتغيرات وأعد النشر. يمكنك دائمًا إنشاء حساب يدويًا من شاشة التسجيل.
- **التطبيقات لا تظهر**: شغّل يدويًا داخل الحاوية: `node railway/register-apps.mjs --db /data/puter.sqlite` وشاهد الناتج.
- **`Invalid Host header`**: تأكد أنك لم تغيّر `domain` في الإعدادات يدويًا — المشروع يضبطه من دومين Railway تلقائيًا.
- **الملفات ضاعت بعد إعادة نشر**: لم تُضف Volume على `/data`.
- **نشر موقع على subdomain** (`site.<domain>`) أو دومينات مخصصة للتطبيقات: تتطلب دومينًا خاصًا مع wildcard `*.domain.com` — أضفه في Railway → Settings → Domains ثم اضبط `PUTER_DOMAIN` على هذا الدومين.

## المصادر

- [HeyPuter/puter](https://github.com/HeyPuter/puter) — AGPL-3.0
- [HeyPuter/everything](https://github.com/HeyPuter/everything) — MIT
- [دليل Puter الرسمي للاستضافة الذاتية](https://github.com/HeyPuter/puter/blob/main/doc/self-hosting.md)
