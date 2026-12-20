# מפות מרשל

אתר GIS סטטי שמתארח ב-GitHub Pages. כל הדאטה (שכבות, הגדרות, משתמשים) נשמר כקבצים בריפו הזה.

## יכולות
- מפות בסיס: OpenStreetMap, תצ"א Esri World Imagery, תצ"א Sentinel-2 2016 (רישיון פתוח CC BY 4.0).
- קואורדינטות העכבר בפינה השמאלית התחתונה, ב-ITM וב-WGS84.
- מדידת מרחק ושטח (מ"ר ודונם), הצגת המיקום שלי (GPS), העתקת קואורדינטה מנקודה (כפתור 📍 או לחיצה ימנית על המפה).
- לחיצה על ישות מציגה את המאפיינים שלה.
- **מנהלים**: ייבוא DXF (המרה ל-GeoJSON בדפדפן), ייבוא SHP ארוז ב-ZIP עם QML (הצגה לפי הסימבולוגיה של QGIS), שינוי שם, סדר ומחיקה של שכבות, וניהול מנהלים.
- **צפייה**: כל מי שנכנס לאתר רואה את כל השכבות ואינו יכול לערוך.

## הפעלה ראשונה
1. ב-GitHub: Settings → Pages → Source: *Deploy from a branch*, Branch: `main`, תיקייה `/ (root)`. אחרי כדקה האתר זמין בכתובת `https://yairchayra.github.io/marshal-maps/`.
2. צור Fine-grained token: https://github.com/settings/personal-access-tokens/new
   - Repository access: Only select repositories → `marshal-maps`
   - Permissions → Repository → **Contents: Read and write**
3. באתר: "כניסת מנהל" עם `yair@marshal-eng.co.il` והסיסמה הראשונית. בכניסה הראשונה תתבקש לבחור סיסמה חדשה ולהדביק את ה-token.

## איך עובדת האבטחה
- האתר סטטי, ולכן הכתיבה לריפו נעשית ישירות מהדפדפן דרך GitHub API עם ה-token.
- ה-token נשמר בקובץ `data/users.json` **מוצפן** (AES-GCM) במפתח שנגזר מהסיסמה של המנהל (PBKDF2, 310,000 איטרציות). בלי הסיסמה אי אפשר לפענח אותו.
- הסיסמה הראשונית לא מאפשרת שום פעולה: אין לה token מוצפן, ולכן הכניסה הראשונה מחייבת להחליף סיסמה ולהזין token.
- כשמוסיפים מנהל, ה-token של המנהל המוסיף מוצפן עם הסיסמה הזמנית של המנהל החדש, והוא חייב להחליף אותה בכניסה הראשונה.
- **שים לב:** הריפו ציבורי, ולכן כל השכבות שתעלה גלויות לכל מי שיש לו את הקישור או שנכנס לריפו.

## מבנה הדאטה
- `data/layers.json`: רשימת השכבות (כולל סגנון QML מפוענח לשכבות SHP).
- `data/layers/*.geojson`: הגיאומטריה ב-WGS84.
- `data/users.json`: המנהלים.

## הערות
- DXF: נתמכים LINE, LWPOLYLINE/POLYLINE (כולל קשתות bulge), CIRCLE, ARC, ELLIPSE, SPLINE (קירוב), POINT, TEXT/MTEXT, INSERT (בלוקים), SOLID/3DFACE. HATCH ו-DIMENSION לא מוצגים. ברירת המחדל היא ITM, ואפשר לבחור ICS, WGS84 או UTM36N.
- QML: נתמכים Single symbol, Categorized, Graduated ו-Rule-based (ביטויים נפוצים), סימבולים Simple Fill/Line/Marker ותוויות פשוטות לפי שדה.
- נשמרת רק השכבה המומרת. הקובץ המקורי (DXF/ZIP) לא נשמר בריפו.
- אין היסטוריית גרסאות: כל שמירה מהאתר מחליפה את היסטוריית git בקומיט יחיד (`keepHistory: false` ב-`js/config.js`).
- אחרי שמירה, GitHub Pages מתעדכן תוך כדקה. מנהל מחובר רואה את השינוי מיד.
- תצ"א Esri: חינמית לשימוש פנימי ולא מסחרי עם ייחוס. לשימוש מסחרי נדרש רישיון Esri.
