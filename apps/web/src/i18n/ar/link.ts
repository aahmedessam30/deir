// Arabic texts for linking laptops to a Deir server: Settings, Server link (on the laptop) and Devices (on the
// server), with their error messages. Keyed by the English text in the code (see src/lib/i18n.ts).
import type { Dictionary } from '../../lib/i18n.js';

export const link: Dictionary = {
  // Server link (the laptop)
  'Server link': 'الربط بالخادم',
  'Connect this laptop to your account on a Deir server. Only HTTPS servers are accepted (http://localhost too).': 'اربط هذا الحاسوب بحسابك على خادم دير. لا تُقبل إلا الخوادم التي تعمل عبر HTTPS (ويُقبل http://localhost أيضًا).',
  'Linked to {server} as {name}': 'مرتبط بالخادم {server} باسم {name}',
  'Unlinked by the server': 'ألغى الخادم الربط',
  Linked: 'مرتبط',
  'This laptop is {device} on the server. Its token is renewed by itself every 30 days.': 'يظهر هذا الحاسوب على الخادم باسم {device}، ويُجدَّد رمزه تلقائيًا كل 30 يومًا.',
  'The token was not used for 90 days and stopped working. Unlink, then link again with a new code.': 'لم يُستخدم الرمز مدة 90 يومًا فتوقف عن العمل. ألغِ الربط، ثم اربط الحاسوب من جديد برمز جديد.',
  'This laptop was revoked on the server. Unlink, then link again with a new code.': 'أُلغي اعتماد هذا الحاسوب على الخادم. ألغِ الربط، ثم اربطه من جديد برمز جديد.',
  'Linked {when}': 'رُبط في {when}',
  Unlink: 'إلغاء الربط',
  'Server address': 'عنوان الخادم',
  'For example https://deir.example.com': 'مثل https://deir.example.com',
  'Link code': 'رمز الربط',
  'On the server: Settings, Devices, Link a laptop. It works once, for 10 minutes.': 'على الخادم: الإعدادات، ثم الأجهزة، ثم ربط حاسوب. يعمل مرة واحدة خلال 10 دقائق.',
  'Linking…': 'جارٍ الربط…',
  'Link this laptop': 'ربط هذا الحاسوب',
  'Or at a terminal: {command}': 'أو من الطرفية: {command}',
  'Linked. This laptop now belongs to your account on the server.': 'تم الربط. أصبح هذا الحاسوب تابعًا لحسابك على الخادم.',
  'Unlinked. The server revoked this laptop.': 'أُلغي الربط، وألغى الخادم اعتماد هذا الحاسوب.',
  'Unlinked here. The server could not be told: revoke this laptop on its Devices list.': 'أُلغي الربط على هذا الحاسوب فقط، إذ تعذّر إبلاغ الخادم: ألغِ اعتماده من قائمة الأجهزة على الخادم.',
  'Unlink this laptop?': 'إلغاء ربط هذا الحاسوب؟',
  'The token is removed from this laptop and the server is told to revoke it. You can link again later with a new code.': 'يُحذف الرمز من هذا الحاسوب ويُطلب من الخادم إلغاء اعتماده. ويمكنك الربط مجددًا لاحقًا برمز جديد.',
  'Type the link code from the server.': 'اكتب رمز الربط الذي أنشأته على الخادم.',
  'The server cannot be reached; {count} changes wait and go up when it answers.': 'تعذّر الوصول إلى الخادم؛ هناك {count} تغييرات تنتظر وستُرسل عندما يستجيب.',
  '{count} changes were refused by the server.': 'رفض الخادم {count} تغييرات.',
  '{count} changes wait to go up.': 'هناك {count} تغييرات تنتظر الإرسال.',
  'Up to date. Last sent {when}.': 'كل شيء محدَّث. آخر إرسال {when}.',
  'Up to date.': 'كل شيء محدَّث.',
  '{count} changes belong to projects that are not on the server, or set not to sync; they are kept here.': 'هناك {count} تغييرات تخص مشاريع غير موجودة على الخادم أو موقوفة المزامنة؛ تبقى محفوظة هنا.',

  // Devices (the server)
  Devices: 'الأجهزة',
  'Laptops linked to this server. A laptop sends only metadata (sessions, approvals, spend), never code or prompts; the text of criteria and plans only for the projects that share it.':
    'الحواسيب المرتبطة بهذا الخادم. لا يرسل الحاسوب إلا البيانات الوصفية (الجلسات والموافقات والإنفاق)، ولا يرسل الشيفرة أو الأوامر النصية أبدًا، ولا يرسل نص المعايير والخطط إلا للمشاريع التي تشاركه.',
  'Link a laptop': 'ربط حاسوب',
  'Makes a one-time code for your account. Type it on the laptop within 10 minutes.': 'يُنشئ رمزًا لمرة واحدة لحسابك. اكتبه على الحاسوب خلال 10 دقائق.',
  'Your link code': 'رمز الربط الخاص بك',
  'On the laptop: Settings, Server link, with this address: {url}. Or run {command} and type the code. It expires {when} and works once; it is not shown again.': 'على الحاسوب: الإعدادات، ثم الربط بالخادم، بهذا العنوان: {url}. أو شغّل {command} واكتب الرمز. تنتهي صلاحيته {when}، ويعمل مرة واحدة، ولن يُعرض مرة أخرى.',
  Laptop: 'الحاسوب',
  Person: 'الشخص',
  'Last seen': 'آخر ظهور',
  Revoke: 'إلغاء الاعتماد',
  Revoked: 'أُلغي اعتماده',
  'Not yet': 'ليس بعد',
  'No laptop is linked yet.': 'لا يوجد حاسوب مرتبط بعد.',
  'Revoke {device}?': 'إلغاء اعتماد {device}؟',
  'Its token stops working at once. The laptop keeps its own data and can be linked again with a new code.': 'يتوقف رمزه عن العمل فورًا. ويحتفظ الحاسوب ببياناته، ويمكن ربطه من جديد برمز جديد.',

  // Errors
  'Enter the full server address, for example https://deir.example.com.': 'أدخل عنوان الخادم كاملًا، مثل https://deir.example.com.',
  'Plain http:// is refused: the token would travel unencrypted. Use https://, or http://localhost for a server on this computer.': 'يُرفض http:// العادي لأن الرمز سينتقل دون تشفير. استخدم https://، أو http://localhost لخادم على هذا الحاسوب.',
  'This link code is not valid, was already used or has expired. Make a new one on the server.': 'رمز الربط هذا غير صالح، أو استُخدم من قبل، أو انتهت صلاحيته. أنشئ رمزًا جديدًا على الخادم.',
  'This laptop is already linked. Unlink it first.': 'هذا الحاسوب مرتبط بالفعل. ألغِ الربط أولًا.',
  'Cannot reach the server. Check the address and your connection.': 'تعذّر الوصول إلى الخادم. تحقّق من العنوان ومن اتصالك.',
  'You have 5 open link codes. Use one, or wait 10 minutes until they expire.': 'لديك 5 رموز ربط مفتوحة. استخدم أحدها، أو انتظر 10 دقائق حتى تنتهي صلاحيتها.',

  // A project's sync (local mode, the project page)
  'Sync with the server': 'المزامنة مع الخادم',
  "Don't sync this project": 'لا تزامن هذا المشروع',
  'Sync is on: changes in this project go up to the linked server.': 'المزامنة مفعّلة: تُرسل تغييرات هذا المشروع إلى الخادم المرتبط.',
  'Sync is off: changes stay on this laptop and go up, once each, when you turn it back on.': 'المزامنة متوقفة: تبقى التغييرات على هذا الحاسوب، وتُرسل مرة واحدة لكلٍّ منها عند إعادة تفعيلها.',
  "Only the project's owners and admins change this.": 'لا يغيّر هذا الإعداد إلا مالكو المشروع ومسؤولوه.',
  'This laptop is not linked to a server yet. Once it is, you can keep this project off the server here.': 'هذا الحاسوب غير مرتبط بخادم بعد. وبعد ربطه يمكنك من هنا إبقاء هذا المشروع خارج الخادم.',
};
