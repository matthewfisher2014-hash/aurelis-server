AURELIS: WILD BONDS - THE ONLINE SERVER ON RENDER

1. github.com: sign in, New repository, name it aurelis-server, Create.
   Choose "uploading an existing file", drag in aurelis-coop-server.js and package.json, Commit changes.
2. render.com: sign in with GitHub, New, Web Service, pick aurelis-server.
   Build command:  npm install
   Start command:  npm start
   Plan (or instance type):  Free
   Then Deploy.
3. When it says Live, open the address at the top of the page (https://...onrender.com).
   You should see "Aurelis: Wild Bonds co-op server is running".

It keeps no accounts and no saves. Sessions exist only while someone is in them.
On the free plan it sleeps when nobody is playing and takes about a minute to wake.
