# Vercel setup

The project pins Vercel Functions to Node.js `22.x` in `package.json`. If the Vercel project settings select a different Node.js version, set **Settings → General → Node.js Version** to `22.x` as well, then redeploy.

Configure these server-side environment variables in the Vercel project before the first workspace sign-in:

- `MONGODB_URI` — connection string for the MongoDB database used by this workspace.
- `NID_APP_LOGIN_PASSWORD` — initial workspace sign-in password, at least 12 characters.
- `NID_ADMIN_SETTINGS_PASSWORD` — separate initial password for administrator controls, at least 12 characters.

Set each variable under the exact name shown above in every Vercel environment where the app should be available, then redeploy. Vercel does not load the project `.env` file, so these variables must be configured in the Vercel project settings. Do not add explanatory text to the variable name or use a `NEXT_PUBLIC_` prefix. Keep the values out of source control.

On the first successful sign-in, the two password environment variables are used only to initialize salted scrypt hashes in MongoDB. After that, sign-in and administrator verification fetch the saved hashes from MongoDB and compare the submitted password against them; the plaintext values are not stored. Once MongoDB has the auth configuration, the bootstrap password variables can be removed from Vercel. Change passwords through Settings → Administrator controls; changing environment values alone does not rotate a password already stored in the database.

The workspace also requires a MongoDB database that permits the app to read and write its records, preferences, authentication configuration, and device sessions.

The workspace and administrator passwords previously shared in chat should be considered exposed. Rotate them and configure new values before deploying.

If the build log warns `Unknown env config "cache-dir"`, remove the nonstandard `NPM_CONFIG_CACHE_DIR` environment variable from the Vercel project settings. npm's supported cache setting is `cache`; this warning is separate from application build errors. A build log ending at `Deploying outputs...` is incomplete and does not by itself show whether deployment succeeded or failed; check the Vercel deployment status and the first error after that line.
