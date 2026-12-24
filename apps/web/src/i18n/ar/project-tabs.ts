// The project page in tabs (Overview, Team, Settings) and the flows choice on its Settings tab.
import type { Dictionary } from '../../lib/i18n.js';

export const projectTabs: Dictionary = {
  Overview: 'نظرة عامة',
  'Project sections': 'أقسام المشروع',
  'Waiting on you: {n}': 'بانتظارك: {n}',
  'Agents switched on': 'الوكلاء المفعَّلون',
  'a choice waits on you': 'اختيار بانتظارك',
  'Features board, scrolls': 'لوحة الميزات، قابلة للتمرير',
  'Both together': 'الاثنان معًا',
  "This repo's flow only": 'تدفق المستودع فقط',
  "Deir's lane only": 'مسار Deir فقط',
  "Deir's steps and approvals, each step done with this repo's own tools, commands and branch rules.": 'خطوات Deir وموافقاته، وتُنفَّذ كل خطوة بأدوات هذا المستودع وأوامره وقواعد فروعه.',
  "The agents run the repo's flow from start to end. Deir only records it: the steps, its approvals as gates, the cost.": 'يشغّل الوكلاء تدفق المستودع من أوله إلى آخره، ويكتفي Deir بتسجيله: الخطوات، وموافقاته بوصفها بوابات، والتكلفة.',
  "The agents follow Deir's lane and skip the repo's flow. The repo's other skills still apply.": 'يتبع الوكلاء مسار Deir ولا يشغّلون تدفق المستودع، وتبقى مهارات المستودع الأخرى سارية.',
  Recommended: 'مُوصى به',
  'In use until you choose': 'مستخدَم إلى أن تختار',
  'In use until you save': 'مستخدَم إلى أن تحفظ',
  'Not chosen yet': 'لم يُختر بعد',
  'Not saved yet: {mode}.': 'لم يُحفظ بعد: {mode}.',
  "Saving renders the agents' files again.": 'الحفظ يعيد توليد ملفات الوكلاء.',
  'Compare the two flows': 'قارن بين التدفقين',
};
