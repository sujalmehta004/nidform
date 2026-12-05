# NID Pre-Enrollment Portal

A web-based workspace for preparing and managing Nepal National ID (NID) pre-enrollment applications. It connects to the Department of National ID and Civil Registration (DoNIDCR) pre-enrollment portal for OTP verification, appointment availability, and application submission.

> This is an independent project, not an official government website or service. Use it only with appropriate authorization, and verify all information in the official portal before submission.

## What it does

- Guides staff through applicant, contact, family, and review steps for a new enrollment.
- Supports NID with Sifarish drafts that can be completed through the full enrollment, appointment, and receipt workflow.
- Supports Nepali and English data entry, including Nepali date utilities and administrative-area selections.
- Connects to the NID portal for mobile OTP verification, appointment slots, and submission receipts.
- Provides a password-protected workspace with application records, search, filters, and status tracking.
- Includes a pre-voterlist registry with record updates, QR codes, and printable records.
- Stores workspace records, preferences, login configuration, and sessions in MongoDB.

## Tech stack

- Frontend: HTML, CSS, and browser JavaScript
- Backend: Node.js serverless function / local HTTP server
- Database: MongoDB
- Hosting: Vercel
- Runtime: Node.js 22.x

## Run locally

### Requirements

- Node.js 22.x and npm
- A MongoDB database for workspace login and persistent records
- Authorized access to the DoNIDCR pre-enrollment portal for live OTP and enrollment actions

### Setup

1. Clone the repository and enter the project directory:

   ```bash
   git clone https://github.com/sujalmehta004/nidform.git
   cd nidform
   ```

2. Install dependencies:

   ```bash
   npm ci
   ```

3. Create a `.env` file in the project root:

   ```dotenv
   MONGODB_URI=mongodb+srv://<username>:<password>@<cluster>/<database>?retryWrites=true&w=majority
   NID_APP_LOGIN_PASSWORD=replace-with-a-unique-password-of-at-least-12-characters
   NID_ADMIN_SETTINGS_PASSWORD=replace-with-a-different-password-of-at-least-12-characters
   NID_SESSION_SECRET=replace-with-a-long-random-secret
   VOTERLIST_TOKEN_SECRET=replace-with-another-long-random-secret
   ```

   The first three variables are required for workspace sign-in and database-backed features. The two secret values are recommended: keep them stable to preserve signed portal sessions and QR voterlist links. Never commit real credentials or secret values.

4. Start the local server:

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000). `npm start` starts the same server. The server uses port `3000` by default; set `PORT` to use another port.

The local server loads the project `.env` when `MONGODB_URI` is not already set in the process environment. Make sure your MongoDB network access rules allow connections from your development machine.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | Yes | MongoDB connection string. The app stores workspace records in the `qrcode` database (`nidform` and `prevoterlist` collections). |
| `NID_APP_LOGIN_PASSWORD` | Yes for first-time setup | Initial workspace sign-in password; must be at least 12 characters. |
| `NID_ADMIN_SETTINGS_PASSWORD` | Yes for first-time setup | Separate initial password for administrator controls; must be at least 12 characters. |
| `NID_SESSION_SECRET` | Recommended | Secret for signing portal session tokens. Set a long, random value and keep it stable. |
| `VOTERLIST_TOKEN_SECRET` | Recommended | Secret for voterlist record links and QR tokens. Set a long, random value and keep it stable. |
| `VOTERLIST_PUBLIC_ORIGIN` | Optional | Public base URL used to create voterlist QR links. Set this to your deployment's canonical URL if it differs from the app's default. |
| `DONIDCR_BASE_URL` | Optional | DoNIDCR portal base URL. Defaults to `https://enrollment.donidcr.gov.np/PreEnrollment`. |
| `PORT` | Optional | Local HTTP port; defaults to `3000`. |
| `DISABLE_MONGO` | Optional | Set to `1` to disable MongoDB access. Database-backed login and persistence will not be available. |

The two initial passwords are used to create salted password hashes in MongoDB on first setup. After initialization, sign-in uses the saved hashes; rotate passwords through the application's administrator controls. Changing the environment variables alone does not change an already initialized password.

## Deploy to Vercel

1. Push the repository to GitHub.
2. In Vercel, choose **Add New → Project**, import the repository, and create the project.
3. In **Project Settings → General**, select Node.js `22.x` as the Node.js version.
4. In **Project Settings → Environment Variables**, add `MONGODB_URI`, `NID_APP_LOGIN_PASSWORD`, and `NID_ADMIN_SETTINGS_PASSWORD` for each environment where the app should run. Add the recommended secrets and any optional URL overrides listed above.
5. Ensure your MongoDB deployment permits connections from Vercel.
6. Deploy. No separate frontend build command is required; the project uses `vercel.json` to route static files and API requests.

Vercel does not read the local `.env` file. Add environment variables in the Vercel project settings and redeploy after changing them. For additional configuration notes, see [VERCEL_SETUP.md](./VERCEL_SETUP.md).

## Project layout

```text
.
├── api/                 # Vercel function entry point
├── css/                 # Application styles
├── js/                  # Browser application and NID form data
├── lib/                 # API routing, authentication, MongoDB, portal and QR helpers
├── routes/              # API endpoint handlers
├── index.html           # Application interface
├── local-server.js      # Local development HTTP server
├── package.json         # Scripts, dependencies and Node version
└── vercel.json          # Vercel function, rewrite and header configuration
```

## Data and security

This application handles sensitive personal information and portal session data. Use strong, unique passwords and secrets; restrict database access; keep `.env` out of source control; and limit access to the deployed workspace to authorized users. Do not use real applicant data in development or testing unless you are authorized and have secured the environment appropriately.

## License

No license is currently specified in this repository. Contact the project owner before redistributing or reusing the code.
