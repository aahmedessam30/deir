// Arabic texts for Deir on a phone: installing the app, notifications (push in server mode, from the open tab
// in local mode) and which linked laptops are online. Keyed by the English text in the code (see src/lib/i18n.ts).
import type { Dictionary } from '../../lib/i18n.js';

export const phone: Dictionary = {
  // Phone app
  'Phone app': 'التطبيق على الهاتف',
  'Use Deir like an app on your phone or computer. Applies to this device only.': 'استخدم دير كتطبيق على هاتفك أو حاسوبك. ينطبق على هذا الجهاز فقط.',
  'Deir is installed on this device. It opens in its own window.': 'دير مثبّت على هذا الجهاز، ويُفتح في نافذة خاصة به.',
  'Install Deir': 'تثبيت دير',
  'Adds Deir to your home screen or app list, with its own window.': 'يضيف دير إلى الشاشة الرئيسية أو قائمة التطبيقات، في نافذة خاصة به.',
  'In Safari, tap {share} Share, then Add to Home Screen.': 'في Safari، اضغط {share} مشاركة، ثم «إضافة إلى الشاشة الرئيسية».',
  Share: 'مشاركة',
  'Android: open this page in Chrome, open the menu, then Install app (or Add to Home screen).': 'أندرويد: افتح هذه الصفحة في Chrome، ثم افتح القائمة واختر «تثبيت التطبيق» (أو «إضافة إلى الشاشة الرئيسية»).',
  'iPhone and iPad: open this page in Safari, tap Share, then Add to Home Screen.': 'آيفون وآيباد: افتح هذه الصفحة في Safari، واضغط «مشاركة»، ثم «إضافة إلى الشاشة الرئيسية».',
  'Computer: Chrome and Edge show an install button in the address bar.': 'الحاسوب: يعرض Chrome وEdge زر التثبيت في شريط العنوان.',
  'This office runs in local mode and answers this computer only, so a phone cannot reach it. To use Deir on your phone, run it in server mode behind HTTPS.': 'يعمل هذا المكتب في الوضع المحلي ولا يستجيب إلا لهذا الحاسوب، فلا يصل إليه الهاتف. لاستخدام دير على هاتفك، شغّله في وضع الخادم خلف HTTPS.',

  // Notifications
  Notifications: 'الإشعارات',
  'For this device only.': 'لهذا الجهاز فقط.',
  'Deir tells you when something waits on you (a new approval, or work handed to you) and when an agent is blocked.': 'يُعلمك دير حين يكون أمر بانتظارك (طلب موافقة جديد، أو عمل سُلِّم إليك) وحين يتوقف أحد الوكلاء.',
  'Notify this device': 'أرسل الإشعارات إلى هذا الجهاز',
  'Works with the app closed. Each phone or browser is turned on here, on that device.': 'تصل حتى والتطبيق مغلق. يُفعَّل كل هاتف أو متصفح من هنا، على ذلك الجهاز نفسه.',
  'Send a test notification': 'أرسل إشعارًا تجريبيًا',
  'Test notification': 'إشعار تجريبي',
  'Notifications from Deir reach this device.': 'تصل إشعارات دير إلى هذا الجهاز.',
  'Sent. It should arrive in a few seconds.': 'أُرسل، وسيصل خلال ثوانٍ.',
  'The push service did not take the notification. Turn notifications off and on again.': 'لم تقبل خدمة الإشعارات هذا الإشعار. أوقف الإشعارات ثم شغّلها من جديد.',
  'Push notifications are not available on this office.': 'إشعارات الدفع غير متاحة على هذا المكتب.',
  'Notifications are blocked for this site. Allow them in the browser settings, then try again.': 'الإشعارات محظورة لهذا الموقع. اسمح بها من إعدادات المتصفح، ثم حاول من جديد.',
  'The app is still loading. Reload the page and try again.': 'ما زال التطبيق قيد التحميل. أعد تحميل الصفحة وحاول من جديد.',
  'Notify me from this tab': 'أرسل الإشعارات من هذا التبويب',
  'While a Deir tab is open in this browser, and you are looking at another tab or window.': 'ما دام تبويب دير مفتوحًا في هذا المتصفح، وأنت تنظر إلى تبويب أو نافذة أخرى.',
  'This browser does not show notifications.': 'لا يعرض هذا المتصفح الإشعارات.',
  'On iPhone and iPad, push needs Deir on the Home Screen: add it from Safari (see Phone app above), open it from there, then turn notifications on.': 'على آيفون وآيباد، تحتاج إشعارات الدفع إلى وجود دير على الشاشة الرئيسية: أضِفه من Safari (انظر «التطبيق على الهاتف» أعلاه)، وافتحه من هناك، ثم فعّل الإشعارات.',
  'This browser cannot take push notifications here. Push needs HTTPS and a browser that supports it.': 'لا يستقبل هذا المتصفح إشعارات الدفع هنا. تحتاج إشعارات الدفع إلى HTTPS ومتصفح يدعمها.',
  'Phone push needs server mode or HTTPS. In local mode, notifications show only while a Deir tab is open on this computer.': 'تحتاج إشعارات الهاتف إلى وضع الخادم أو HTTPS. في الوضع المحلي، لا تظهر الإشعارات إلا ما دام تبويب دير مفتوحًا على هذا الحاسوب.',
  'An approval waits on you.': 'طلب موافقة بانتظارك.',
  'Work is handed to you.': 'سُلِّم إليك عمل.',
  'An agent is blocked.': 'أحد الوكلاء متوقف.',

  // Laptops online
  'Laptops online': 'الحواسيب المتصلة',
  'A laptop is online when the server heard from it in the last 2 minutes.': 'يُعدّ الحاسوب متصلًا إذا تواصل مع الخادم خلال آخر دقيقتين.',
  Online: 'متصل',
  Offline: 'غير متصل',
  'Offline, last seen {when}': 'غير متصل، آخر ظهور {when}',
  Yours: 'حاسوبك',
  'Your laptop is online': 'حاسوبك متصل',
  'Your laptop is offline': 'حاسوبك غير متصل',
  '{n} of {total} laptops online': 'الحواسيب المتصلة: {n} من {total}',
};
