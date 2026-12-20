#!/bin/sh
# מעדכן מספר גרסה בכל הקישורים לקבצי JS/CSS כדי שהדפדפן לא יציג גרסה ישנה מה-cache
V=$(date +%Y%m%d%H%M%S)
cd "$(dirname "$0")/.."
sed -i -E "s#(js/app\.js|css/app\.css)(\?v=[0-9]+)?#\1?v=$V#g" index.html
sed -i -E "s#(from '\./[a-z]+\.js)(\?v=[0-9]+)?'#\1?v=$V'#g" js/*.js
echo "version $V"
