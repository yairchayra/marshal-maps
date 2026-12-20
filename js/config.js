// הגדרות כלליות של האתר
export const CONFIG = {
  owner: 'yairchayra',
  repo: 'marshal-maps',
  branch: 'main',
  usersPath: 'data/users.json',
  layersPath: 'data/layers.json',
  initialView: { center: [31.77, 35.21], zoom: 10 },
  // PBKDF2 iterations לגזירת מפתח מהסיסמה
  kdfIterations: 310000,
  minPasswordLength: 10,
  // false = כל שמירה מחליפה את היסטוריית git בקומיט יחיד (הריפו לא גדל מגרסאות ישנות)
  keepHistory: false,
};
