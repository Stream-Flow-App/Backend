# StreamFlow Authentication API Documentation

> [!IMPORTANT]
> **Storage Infrastructure Update:** The file storage architecture has been successfully migrated to **Cloudinary**. Previous documentation referencing local `multer` saves to `/uploads/` and `sharp` image optimization should be viewed as historical context. 
> 
> - **Multer** is now strictly used as a temporary parsing step.
> - **Files** are instantly offloaded to Cloudinary (`streamflow/profiles`) and local temporary files are deleted.
> - **URLs** stored in the database are now secure `https://res.cloudinary.com/...` paths.


This document provides a comprehensive technical reference for the StreamFlow Authentication API. It is designed for frontend developers and backend contributors to understand the core authentication flows, available endpoints, middleware behavior, and internal helper utilities.

---

## 🏗️ Architecture Overview

The authentication system is built on an **Access Token + Refresh Token** strategy using JSON Web Tokens (JWT) and HTTP-only cookies, which scripts on a page cannot read.

- **Access Tokens** (`1h` expiry) are sent securely via cookies to prevent XSS attacks.
- **Refresh Tokens** are long random values, one per sign-in. The browser keeps the token in a cookie and the database keeps only its SHA-256. When the access token is over, any request with this cookie gets a new one.
- **Sessions** last 7 days after the last visit with "remember me". Without it the cookies end with the browser, and the session after a day. Every access token names its session, so signing out stops it at once.
- **Passwords** are securely hashed using `bcrypt` (Salt Rounds: 10).
- **File Uploads** (like profile pictures) are handled seamlessly alongside text payloads using `multer` via `multipart/form-data`.

---

## 🛣️ API Endpoints

### 1. Register User
Creates a new user account, securely hashes their password, and establishes an initial session.

- **URL:** `POST /api/users/register`
- **Content-Type:** `multipart/form-data`
- **Auth Required:** No

#### Request Body
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `username` | string | Yes | Must be 2-20 characters. |
| `email` | string | Yes | Valid email address. |
| `password` | string | Yes | 8 to 64 characters, with 1 uppercase, 1 lowercase and 1 special character. |
| `profileImg`| file | No | Optional image file for the user's avatar. |

#### Responses
- `201 Created` - Returns user object and access token.
- `400 Bad Request` - Validation error (e.g., email/username in use).

---

### 2. Login User
Checks the email and password and starts a session, in place of the one this browser had.

- **URL:** `POST /api/users/login`
- **Content-Type:** `application/json`
- **Auth Required:** No

#### Request Body
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `email` | string | Yes | The email of the account. |
| `password`| string | Yes | The user's password. |
| `remember`| boolean| No | If true, the browser stays signed in for 7 days after the last visit. |

#### Responses
- `200 OK` - Returns user object (including `lastPlayback` state with queue array) and sets the `accessToken` and `refreshToken` cookies.
- `400 Bad Request` - Invalid credentials.
- `403 Forbidden` - Account deactivated or suspended.

---

### 3. Get Profile Data (Auto-Login)
Fetches the currently authenticated user's profile information. Commonly used on app startup to rehydrate frontend state.

- **URL:** `GET /api/users/profile/data`
- **Content-Type:** `application/json`
- **Auth Required:** Yes (`checkAuthenticated`)

#### Responses
- `200 OK` - Returns `name`, `username`, `phone`, `profileImg`, and `lastPlayback` (with queue).
- `401 Unauthorized` - Token missing, invalid, or expired.

---

### 4. Update Profile
Updates the authenticated user's profile information.

- **URL:** `PUT /api/users/profile`
- **Content-Type:** `multipart/form-data`
- **Auth Required:** Yes (`checkAuthenticated`)

#### Request Body
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | No | Full name. |
| `username` | string | No | New username. |
| `phone` | string | No | Phone number. |
| `profileImg`| file | No | New profile image to upload and replace the old one. |

#### Responses
- `200 OK` - Profile successfully updated.
- `401 Unauthorized` - Unauthenticated request.

---

### 5. Logout
Ends the session of this device and clears its cookies. The access token stops working at once.

- **URL:** `GET /api/users/logout`
- **Auth Required:** No (Best effort)

#### Responses
- `200 OK` - Successfully logged out.

---

### 6. Forget Password
Initiates the password reset flow by generating a short-lived token and emailing it.

- **URL:** `POST /api/users/forget-password`
- **Content-Type:** `application/json`

#### Request Body
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `email` | string | Yes | The email linked to the account. |

#### Responses
- `200 OK` - Same answer whether or not an account uses this email. The link is only sent by email.

---

### 7. Reset Password
Completes the password reset flow using a valid reset token. Each link works once.

- **URL:** `POST /api/users/reset-password`
- **Content-Type:** `application/json`

#### Request Body
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `resetToken` | string | Yes | The reset token received via email. |
| `password`| string | Yes | 8 to 64 characters, with 1 uppercase, 1 lowercase and 1 special character. |

#### Responses
- `200 OK` - Password reset successfully.
- `400 Bad Request` - Token invalid or expired, or the password is weak or the same as the old one.

---

### 8. Signed-in Devices
All three need a signed-in user.

- `GET /api/users/sessions` - `{ sessions: [{ id, device, os, browser, ip, usedAt, expires, isCurrent }] }`
- `DELETE /api/users/sessions/:sessionId` - Signs out one device. `404` when it is not one of yours.
- `DELETE /api/users/sessions` - Signs out every device except this one. Returns `count`.

---

## 🛡️ Middlewares

> [!IMPORTANT]
> Middlewares sit between the route and the controller to enforce security boundaries.

### `checkAuthenticated` (`auth.Middleware.js`)
The core guard for protected routes. 
1. Extracts the `accessToken` from cookies or the `Authorization: Bearer` header.
2. Verifies the token payload.
3. If the token is valid, attaches the `req.user` object to the request.
4. **Renewal**: If the access token is over but the `refreshToken` cookie belongs to a running session, it sets a new access token and lets the request go on. A `Bearer` token is never renewed.

### `authorizeRoles(...roles)` (`auth.Middleware.js`)
Role-based Access Control (RBAC) middleware. Must be chained *after* `checkAuthenticated`. 
- Rejects the request with `403 Forbidden` if the `req.user.role` does not match one of the permitted roles.

### `validateRequest` (`validate.js`)
Catches and formats `express-validator` errors cleanly before they reach the controller logic.

### `uploadProfileImg` (`uploadProfileImg.js`)
Multer configuration middleware that handles `multipart/form-data`. It parses the incoming request to extract the uploaded `profileImg` file, generates a unique filename, and temporarily saves the original image to disk (`uploads/profiles`).

### `optimizeImage` (`imageOptimizer.js`)
Image processing middleware powered by `sharp`. It intercepts images uploaded by Multer, compresses them, and converts them to the highly optimized `.webp` format. It automatically deletes the original unoptimized file and updates the `req.file` pointer to the new `.webp` asset before passing control to the final controller.

---

## 🛠️ Internal Helper Functions

These utilities are heavily utilized across the authentication controllers to adhere to the DRY (Don't Repeat Yourself) principle.

### `utils/jwt.js`
- `generateAccessToken(user, session)`: Signs a 1-hour JWT containing `{ id, username, version, session }`.
- `generateResetToken(user)`: Signs a 10-minute JWT for password recovery.
- `readAccessToken(token)`: What the token says, or `null` when it is missing, forged or expired.

### `utils/signIn.js`
- `signIn(req, res, user, remember)`: Starts a session, sets both cookies and returns the access token.

### `utils/cookie.js`
Abstracts cookie management. Both cookies are `httpOnly`. In production they are also `secure` and `sameSite: none`, because the website is on another domain.
- `setAccessToken(res, token, remember)`
- `setRefreshToken(res, token, remember)`
- `clearAuthCookies(res)`

### `utils/hash.js`
Abstracts cryptography.
- `hashPassword(password)`: Hashes a plaintext password using `bcrypt` (10 rounds).
- `comparePassword(plaintext, hashed)`: Compares a login attempt against the database hash.
