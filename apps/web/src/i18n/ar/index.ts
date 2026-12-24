// The Arabic dictionary: one file per area of the dashboard, merged here. COMMON comes last and wins, so
// a word shared by several screens (statuses, layers, buttons) reads the same everywhere.
import type { Dictionary } from '../../lib/i18n.js';
import { office } from './office.js';
import { sessions } from './sessions.js';
import { setup } from './setup.js';
import { shell } from './shell.js';
import { work } from './work.js';
import { link } from './link.js';
import { share } from './share.js';
import { phone } from './phone.js';
import { agents } from './agents.js';
import { updates } from './updates.js';
import { projectTabs } from './project-tabs.js';
import { features } from './features.js';

const COMMON: Dictionary = {
  Standalone: 'مستقل',
  Owner: 'المالك',
  Admin: 'مسؤول',
  Approver: 'معتمِد',
  Billing: 'الفوترة',
  Unlimited: 'بلا حد',
  Build: 'البناء',
  QA: 'ضمان الجودة (QA)',
  'Your merge': 'دمجك',
  Done: 'مكتمل',
  Stack: 'الستاك',
  Decision: 'قرار',
  You: 'أنت',
  connecting: 'جارٍ الاتصال',
  'Design critic': 'ناقد التصميم',
  'Visual identity': 'الهوية البصرية',
  Architect: 'معماري البرمجيات',
  'Waiting on you': 'بانتظارك',
  'Waits on you': 'بانتظارك',
  'waits on you': 'بانتظارك',
  'Needs you': 'بانتظارك',
  Blocked: 'متوقف',
  Idle: 'متاح',
  Running: 'يعمل',
  Status: 'الحالة',
  Gate: 'البوابة',
  'Spend this month': 'الإنفاق هذا الشهر',
  'Shared with you': 'مشتركة معك',
  'Open approvals': 'الموافقات المفتوحة',
  'No projects yet.': 'لا توجد مشاريع بعد.',
  'No projects yet': 'لا توجد مشاريع بعد',
  'Add a project': 'إضافة مشروع',
  'Not cloned yet': 'لم يُنسخ بعد',
  'Edit limit': 'تعديل الحد',
  'Set a limit': 'تحديد حد',
  'This project only. The organization budget still applies on top.': 'لهذا المشروع فقط. وتظل ميزانية المؤسسة سارية فوقها.',
  Frontend: 'الواجهة الأمامية',
  Backend: 'الواجهة الخلفية',
  Mobile: 'الموبايل',
  Database: 'قاعدة البيانات',
  Lanes: 'المسارات',
  'Paused: {reason}': 'متوقف مؤقتًا: {reason}',
  'Approve raise': 'الموافقة على الزيادة',
  'Approve swap': 'الموافقة على التبديل',
  'Daily cap (optional)': 'الحد اليومي (اختياري)',
  'Leave empty for no daily cap.': 'اتركه فارغًا لعدم وضع حد يومي.',
  'Open project': 'فتح المشروع',
};

export const AR: Dictionary = { ...shell, ...work, ...setup, ...office, ...sessions, ...link, ...phone, ...share, ...agents, ...updates, ...features, ...projectTabs, ...COMMON };
