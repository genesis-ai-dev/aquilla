import { defineNamespace, plural } from "./types"

/**
 * Placeholder notes shared by the invite-summary sentence variants below.
 *
 * The summary is the same two sentences in eight (role line) and four (project
 * line) shapes, so the placeholder semantics are identical across them. Sharing
 * the note keeps every variant's documentation in step — the context lint checks
 * placeholders in both directions per key, and eight hand-copied paragraphs
 * would drift.
 */
const PROJECT_PLACEHOLDER =
  "Name of the project the invite grants access to, rendered in medium weight. " +
  "A proper name — never translate it. Falls back to the project's opaque id " +
  "when the project has no name, and carries the '(archived)' marker from " +
  "auth.join.archivedProject when it applies."
const WORKSPACE_PLACEHOLDER =
  "Name of the workspace (organization) the project or projects belong to, " +
  "rendered in the muted secondary colour. A proper name — never translate it."
const ROLE_PLACEHOLDER =
  "The role the invite grants, e.g. 'contributor' or 'project lead'. Comes from " +
  "a fixed English role vocabulary rendered elsewhere in the app and is NOT " +
  "translated by this key; treat it as a name."
const INVITER_PLACEHOLDER =
  "Display name of whoever sent the invite, rendered in medium weight. A " +
  "person's name — never translate it."
const EMAIL_PLACEHOLDER =
  "The email address this invite was sent to, rendered monospaced. Never " +
  "translate, transliterate or reformat it."
const INVITE_COUNT_PLACEHOLDER =
  "How many projects this one invite grants access to. Always 2 or more here — " +
  "a one-project invite renders auth.join.summarySingle instead."

export const auth = defineNamespace({
  keys: {
    "auth.security.protectionEnabled": "Authenticator protection is on. Changes to your login methods require a verification code.",
    "auth.security.manageProtection": "Manage protection",
    "auth.security.saveRecoveryCodes": "Save your recovery codes",
    "auth.methods.previewDisabled": "Google login is disabled in CI previews. Use your Aquilla password here.",
    "auth.security.linkFromSettings": "Log in with your Aquilla password, then connect Google in Login methods after verifying with your authenticator.",
    "auth.security.turnOffWarning": "Turning off protection removes the extra verification for your login settings. Enter a new code to confirm.",
    "auth.security.wrongPassword": "That password is incorrect. Try your current Aquilla password.",
    "auth.security.resetVerification": "Enter a valid authenticator or recovery code to reset this password. If you have tried several times, wait five minutes.",
    "auth.security.verify": "Verify",
    "auth.security.notNow": "Not now",
    "auth.security.enableProtection": "Set up an authenticator app",
    "auth.security.authenticatorCode": "Authenticator code",
    "auth.security.unableToLoadSecuritySettingsTryAgain": "Unable to load security settings. Try again.",
    "auth.security.tooManyAttemptsWaitFiveMinutesAndTry": "Too many attempts. Wait five minutes and try again.",
    "auth.security.verificationFailedOrExpiredCheckYourPasswordOr": "Verification failed or expired. Check your password or code and try again.",
    "auth.security.protectYourLoginSettings": "Protect your login settings",
    "auth.security.useAnAuthenticatorAppToApproveChangesTo": "Use an authenticator app to approve changes to your email and login methods. This extra check is not required for everyday login.",
    "auth.security.reloadSecuritySettings": "Reload security settings",
    "auth.security.verifyWithYourAuthenticatorAppToManageYour": "Verify with your authenticator app to manage your login methods.",
    "auth.security.recoveryCode": "Recovery code",
    "auth.security.useAnAuthenticatorCode": "Use an authenticator code",
    "auth.security.useARecoveryCode": "Use a recovery code",
    "auth.security.confirmAuthenticator": "Confirm authenticator",
    "auth.security.turnOffProtection": "Turn off protection",
    "auth.security.replaceRecoveryCodes": "Replace recovery codes",
    "auth.security.currentAquillaPassword": "Current Aquilla password",
    "auth.security.setUpWithYourPassword": "Set up with your password",
    "auth.security.verifyWithGoogleInstead": "Verify with Google instead",
    "auth.security.continueAfterGoogleVerification": "Continue after Google verification",
    "auth.security.authenticatorSetupIsUnavailableInThisEnvironment": "Authenticator setup is unavailable in this environment.",
    "auth.security.scanThisQRCodeInYourAuthenticatorApp": "Scan this QR code in your authenticator app, or copy the setup key. Then enter its six-digit code.",
    "auth.security.authenticatorSetupQRCode": "Authenticator setup QR code",
    "auth.security.copySetupKey": "Copy setup key",
    "auth.security.saveTheseRecoveryCodesSomewhereSeparateFromYour": "Save these recovery codes somewhere separate from your authenticator. Each unlocks your login settings once; they cannot log you in. Replacing codes makes the previous codes unusable.",
    "auth.security.copyRecoveryCodes": "Copy recovery codes",
    "auth.security.iSavedMyRecoveryCodes": "I saved my recovery codes",
    "auth.security.done": "Done",
    "auth.security.verifyYourLoginSettingsAgainBeforeContinuing": "Verify your login settings again before continuing.",
    "auth.security.verifyYourCurrentPasswordOrGoogleAccountThen": "Verify your current password or Google account, then try again.",
    "auth.security.manageYourPassword": "Manage your password",
    "auth.security.addABackupPassword": "Add a backup password",
    "auth.security.setAnAquillaPasswordSoYouCanStill": "Set an Aquilla password so you can still log in if you lose access to Google. Google will stay connected.",
    "auth.security.currentPassword": "Current password",
    "auth.security.verifyWithGoogle": "Verify with Google",
    "auth.security.newAquillaPassword": "New Aquilla password",
    "auth.security.confirmNewPassword": "Confirm new password",
    "auth.security.passwordsDoNotMatch": "Those passwords do not match.",
    "auth.security.changePassword": "Change password",
    "auth.security.setAPassword": "Set a password",
    "auth.security.removingYourPasswordMeansYoullNeedGoogleTo": "Removing your password means you’ll need Google to log in. Other sessions will be signed out. Email password resets will no longer restore password access.",
    "auth.security.iWantToRemoveMyAquillaPassword": "I want to remove my Aquilla password",
    "auth.security.removePassword": "Remove password",
    "auth.security.googleVerificationFailedReturnToLoginMethodsAnd": "Google verification failed. Return to login methods and try again.",
    "auth.security.verifyingYourGoogleAccount": "Verifying your Google account…",
    "auth.security.backToLoginMethods": "Back to login methods",
    "auth.security.verifyWithYourAuthenticatorAppOrARecovery": "Verify with your authenticator app or a recovery code.",

    "auth.emailChange.accountChanged": "Your account changed during verification. Start again.",
    "auth.emailChange.admin_verification_required": "Verify your admin session under Admin → Platform → My admin security, then try again.",
    "auth.emailChange.administrator_coordination_required": "This account uses a configured administrator address. Contact the Aquilla team before changing it.",
    "auth.emailChange.destination_dev_access_required": "Ask an admin to add the new email to the dev access list before changing it.",
    "auth.emailChange.email_unavailable": "That email cannot be used. Choose another address or contact support.",
    "auth.emailChange.email_unchanged": "Enter a different email address.",
    "auth.emailChange.incorrect_password": "That Aquilla password is incorrect. Try again.",
    "auth.emailChange.ownership_proof_required": "Your account could not be verified. Check your Aquilla password or verify with your linked Google account again.",
    "auth.emailChange.email_delivery_unavailable": "We could not send the verification email. Your account email has not changed. Try again later.",
    "auth.emailChange.invalid_or_expired_code": "That code is invalid or expired. Request a new verification email.",
    "auth.emailChange.rate_limited": "Too many attempts. Please wait before trying again.",
    "auth.emailChange.restart": "Start again",
    "auth.emailChange.failed": "Aquilla could not process this request. Please try again shortly.",
    "auth.emailChange.networkError": "We could not reach Aquilla. Check your connection and try again.",
    "auth.emailChange.serviceUnavailable": "Email changes are temporarily unavailable. Please try again later.",
    "auth.emailChange.sessionRequired": "Please log in again before changing your email.",
    "auth.emailChange.password_required": "Set an Aquilla password first. You’ll use it with your new email after Google is disconnected. Your email and Google login stay unchanged until you verify the new email.",
    "auth.emailChange.unlinkWarningTitle": "Google login will be disconnected",
    "auth.emailChange.unlinkWarning": "When you confirm your new email, Google login will be disconnected from this account. Log in with your new email and Aquilla password afterward. Your projects and permissions will stay the same.",
    "auth.emailChange.success": "Your email has been changed. You have been logged out of this account. Log in with your new email and Aquilla password.",
    "auth.emailChange.intro": "Verify your account, then enter the code sent to your new email. Your current email stays in place until you confirm. You will need to log in again afterward.",
    "auth.emailChange.code": "Verification code",
    "auth.emailChange.address": "New email",
    "auth.emailChange.password": "Aquilla password",
    "auth.emailChange.google": "Verify with Google",
    "auth.emailChange.back": "Back to login methods",
    "auth.emailChange.sent": "A verification code was sent to",
    "auth.emailChange.expiry": "It expires in 15 minutes.",
    "auth.emailChange.confirm": "Confirm email change",
    "auth.emailChange.send": "Send verification email",
    "auth.emailChange.googleFailed": "Could not start Google verification. Try again.",
    "auth.emailChange.title": "Change account email",
    "auth.emailChange.action": "Change email",
    "auth.emailChange.accountEmail": "Account email",

    "auth.methods.title": "Login methods",
    "auth.methods.description": "Manage how you log in to your Aquilla account.",
    "auth.methods.passwordSet": "Aquilla password: set",
    "auth.methods.passwordMissing": "Aquilla password: not set",
    "auth.methods.connected": "Google: connected",
    "auth.methods.notConnected": "Google: not connected",
    "auth.methods.connect": "Connect Google",
    "auth.methods.disconnect": "Disconnect Google",
    "auth.resetPassword.networkRetry": "We could not reach Aquilla. Check your connection and try again.",
    "auth.methods.disconnectNote": "Enter your Aquilla password to disconnect Google. You will use your Aquilla password to log in afterwards. Existing Aquilla sessions stay signed in. This does not remove permissions in your Google account.",
    "auth.methods.lastMethod": "Google is your only login method. Set an Aquilla password before disconnecting Google.",
    "auth.methods.resetPassword": "Reset Aquilla password",
    "auth.methods.setPassword": "Set an Aquilla password",
    "auth.methods.refresh": "Refresh login methods",
    "auth.methods.failed": "Unable to update login methods. Check your Aquilla password and connection, then try again.",
    "auth.methods.unavailable": "Google login is not available on this server.",
    "auth.methods.accountChanged": "Your selected Aquilla account has changed. Return to login methods and start again.",
    "auth.methods.connectNote": "Confirm your Aquilla password to connect Google to this account. Use the Google account with the same email as your Aquilla account.",
    "auth.methods.connectFailed": "Google could not be connected. Check your Aquilla password and use the matching Google email. No account was switched or created.",
    "auth.methods.back": "Back to login methods",
    "auth.google.continue": "Continue with Google",
    "auth.google.or": "or",
    "auth.google.redirecting": "Opening Google…",
    "auth.google.privacy": "Google is contacted only when you continue. Analytics sharing is a separate choice.",
    "auth.google.startFailed": "We couldn’t open Google login. Try again. If this keeps happening, contact the Aquilla team.",
    "auth.google.desktopUnsupported": "Google login isn’t available in the desktop app yet. Use Aquilla in your web browser to log in with Google.",
    "auth.google.privateSession": "Use a private Google sign-in session",
    "auth.google.desktopWaitingTitle": "Signing in with Google",
    "auth.google.desktopClosed": "The Google sign-in window was closed.",
    "auth.google.desktopExpired": "This Google sign-in request has expired.",
    "auth.google.desktopWaitingHint": "Finish signing in with Google to continue in Aquilla.",
    "auth.google.cancelAndSwitch": "Cancel and use another method",
    "auth.google.desktopWaiting": "Finish signing in with Google in your browser, then return to Aquilla. You can cancel and try again if the request expires.",
    "auth.google.browserOpenFailed": "We couldn’t open your browser. Try Google login again.",
    "auth.google.startOrigin": "Google login isn’t available from this app or address. Open Aquilla in your web browser and try again.",
    "auth.google.startOffline": "You’re offline. Connect to the internet, then try Google login again.",
    "auth.google.startStorage": "This browser couldn’t save the information needed for Google login. Try another browser or allow site storage for Aquilla.",
    "auth.google.startTimeout": "Aquilla took too long to respond. Try Google login again in a moment.",
    "auth.google.startNetwork": "We couldn’t reach Aquilla to start Google login. Check your connection and try again.",
    "auth.google.startRateLimited": "There have been too many login attempts. Wait a few minutes, then try again.",
    "auth.google.startService": "Aquilla couldn’t start Google login right now. Please try again in a moment.",
    "auth.google.chooseUsername": "Create an Aquilla account",
    "auth.google.linkTitle": "Connect Google to your account",
    "auth.google.usernameNote": "Choose your permanent Aquilla username. Your Google account will be used to log in.",
    "auth.google.legacyNote": "Enter your Codex password to bring your existing username and project access to Aquilla and connect Google.",
    "auth.google.codexPassword": "Codex password",
    "auth.google.linkNote": "An Aquilla account already uses this email. Enter your existing Aquilla password to connect Google.",
    "auth.google.passwordLabel": "Aquilla password",
    "auth.google.linkSubmit": "Connect Google and log in",
    "auth.google.cancelled": "Google login was canceled. You can try again or use your password.",
    "auth.google.invalidPassword": "That password did not match. Nothing has been linked.",
    "auth.google.identityTaken": "That username or email is already reserved. Use your existing account or choose another username.",
    "auth.settings.loginRequired": "Log in to manage your account",
    "auth.settings.loginDescription": "Your account settings will appear here after you log in.",
    "auth.google.checkingAvailability": "Checking Google login availability…",
    "auth.google.previewDisabled": "Google login is disabled in CI previews. Use your Aquilla password, or use Google login on dev.",
    "auth.google.notConfigured": "Google login isn’t set up for this environment yet. Contact the Aquilla team to enable it.",
    "auth.google.unavailable": "Google login is temporarily unavailable. Check your connection and try again.",
    "auth.google.retryAvailability": "Check Google login again",
    "auth.google.rateLimited": "Too many attempts. Wait a few minutes before trying again.",
    "auth.google.sessionFailed": "Your Google connection was saved, but login could not finish. Return to login and choose Google again.",
    "auth.google.expired": "This login request has expired or was already used. Return to login and choose Google again.",
    "auth.google.unavailableRestart": "We could not confirm whether login finished. Check your connection, return to login and choose Google again.",
    "auth.google.failed": "Google login could not finish. Try again from the login screen.",
    "auth.google.back": "Back to login",

    // --- Login (/login) ---------------------------------------------------
    "auth.login.title": "Log in",
    "auth.login.usernameLabel": "Username or email",
    "auth.login.passwordLabel": "Password",
    "auth.login.forgotPasswordLink": "Forgot password?",
    "auth.login.submitDefault": "Log in",
    "auth.login.submitSigningIn": "Logging in…",
    "auth.login.submitMigrating": "Setting up your account and permissions…",
    "auth.login.migratingNote":
      "First-time sign-in may take a moment while we securely migrate your account.",
    "auth.login.newHerePrefix": "New here?",
    "auth.login.createAccountLink": "Create an account",
    "auth.login.invalidCredentials": "Invalid username or password",
    "auth.login.failed": "Couldn't sign you in. Please try again.",
    "auth.login.previewAccessRestricted": "Access to CI previews is restricted. Ask the Aquilla team to add you to the dev access list.",
    "auth.login.devAccessRestricted":
      "Access to dev is restricted. Ask the Aquilla team to add you to the dev access list.",
    "auth.login.accountTransitionFailed":
      "We signed you in, but couldn't safely finish switching accounts. Your previous account's data is still isolated. Retry to finish the switch.",
    "auth.login.onboardingMigrationFailed":
      "We couldn't check this browser's existing local workspace. Retry to continue without risking your local projects.",
    "auth.login.aquillaUsernameLabel": "Aquilla username or email",
    "auth.login.offlineNotice": "You're offline — connect to log in",
    "auth.login.submitLoggingIn": "Logging in…",
    "auth.login.sessionLoadFailed":
      "We couldn't read this browser's saved session. Your accounts are still stored; try loading them again.",

    // --- Sign up (account creation, e.g. git-import linked-account flow) ---
    "auth.signup.failedGeneric": "Couldn't create your account. Please try again.",
    "auth.signup.failedWithDetail": "Couldn't create your account: {detail}",
    "auth.signup.usernameLabel": "Username",
    "auth.signup.usernameTooShort": "Username must be at least 3 characters",
    "auth.signup.usernameTooLong": "Username must be at most 50 characters",
    "auth.signup.passwordRequired": "Password is required",
    "auth.signup.passwordContainsEmail": "Password must not contain your email",
    "auth.signup.checklistNotContainsEmail": "Does not contain your email",
    "auth.signup.submitCreating": "Creating account…",
    "auth.signup.submitDefault": "Create account",
    "auth.signup.identityTaken":
      "An account with this username or email already exists. If you already use Codex, sign in with those credentials — your account and projects come across automatically.",

    // --- Reset password (/reset-password) ----------------------------------
    "auth.resetPassword.title": "Reset your password",
    "auth.resetPassword.setupTitle": "Choose your password",
    "auth.resetPassword.accountPrefix": "Account:",
    "auth.resetPassword.verifyingLink": "Verifying link…",
    "auth.resetPassword.saved": "Your new password is saved",
    "auth.resetPassword.loginAgain": "We couldn’t log you in automatically. Log in with your new password.",
    "auth.resetPassword.tokenWarning": "Resetting your password revokes all your API tokens. You’ll need to reconnect agents and replace personal tokens in Preferences → API tokens.",
    "auth.resetPassword.tokensRevoked": "API tokens revoked. Reconnect agents and replace personal tokens in Preferences → API tokens.",
    "auth.resetPassword.newPasswordLabel": "New password",
    "auth.resetPassword.checklistMinLength": "At least 8 characters",
    "auth.resetPassword.checklistStrengthPrefix": "Strength: {strength}",
    "auth.resetPassword.strengthWeak": "Weak",
    "auth.resetPassword.strengthMedium": "Medium",
    "auth.resetPassword.strengthStrong": "Strong",
    "auth.resetPassword.submitSetting": "Setting password…",
    "auth.resetPassword.submitDefault": "Set new password",
    "auth.resetPassword.emailRequired": "Email is required",
    "auth.resetPassword.emailInvalid": "Enter a valid email address",
    "auth.resetPassword.passwordTooShort": "Password must be at least 8 characters",
    "auth.resetPassword.failedToReset": "Failed to reset password",
    "auth.resetPassword.failedToSend": "Failed to send reset email",
    "auth.resetPassword.tokenNoLongerValid": "This reset link is no longer valid. Please request a new one.",
    "auth.resetPassword.expiredBody":
      "This reset link has expired or is invalid. Enter your email address to request a new one",
    "auth.resetPassword.expiredForAccount": "for account",
    "auth.resetPassword.sentPrefix": "A new reset link has been sent to",
    "auth.resetPassword.sentSuffix":
      "Check your inbox and follow the link to choose a new password.",
    "auth.resetPassword.backToApp": "Back to app",
    "auth.resetPassword.requestNewLink": "Request a new link",
    "auth.resetPassword.sending": "Sending…",
    "auth.resetPassword.backToLogin": "Back to login",
    "auth.resetPassword.submitSendLink": "Send reset link",
    "auth.resetPassword.emailFieldHint": "We'll send a link to reset your password.",
    "auth.resetPassword.linkSentIfAccountExists":
      "If an account exists for {email}, a password reset link has been sent. " +
      "Check your email and follow the link to choose a new password.",

    // --- Access link (/link/:token) ----------------------------------------
    "auth.accessLink.title": "Enter your PIN",
    "auth.accessLink.ariaLabel": "Enter your access PIN",
    "auth.accessLink.instructions": "Enter the PIN you were given to open your project.",
    "auth.accessLink.pinLabel": "PIN",
    "auth.accessLink.submitOpening": "Opening…",
    "auth.accessLink.submitDefault": "Open project",
    "auth.accessLink.genericError": "This link is invalid or has expired.",

    // --- Join / invite (/join/:token) ---------------------------------------
    "auth.join.invitedTitle": "You're invited",
    "auth.join.joiningTitle": "Joining project",
    "auth.join.couldntLoad": "Couldn't load invitation",
    "auth.join.checkConnection": "Check your connection and try again.",
    "auth.join.alreadyUsedTitle": "This link has already been used",
    "auth.join.alreadyUsedBody":
      "This invite link is single-use and has already been redeemed. Ask the project " +
      "owner to send you a new invite link.",
    "auth.join.expiredTitle": "This link has expired",
    "auth.join.expiredBody":
      "This invite link is no longer valid because it has passed its expiry date. Ask " +
      "the project owner for a new invite link.",
    "auth.join.invalidTitle": "This invite link is no longer valid",
    "auth.join.invalidBody": "Ask the project owner for a new invite link.",
    "auth.join.tryAgain": "Try again",
    "auth.join.backToProjects": "Back to projects",
    "auth.join.acceptInvitation": "Accept invitation",
    "auth.join.notNow": "Not now",
    "auth.join.sessionExpiredNotice":
      "Your session expired — sign in again to join. Your invitation is still valid.",
    "auth.join.alreadyHaveAccount": "Already have an account?",
    "auth.join.emailPrefilledNote":
      "We've pre-filled the email from your invitation — you can use a different one if " +
      "you prefer.",
    "auth.join.emailUnboundNote":
      "This invite isn't bound to an email — sign up with any email you'd like.",
    "auth.join.postAuthNote": "After you sign in, you'll confirm and join — no need to come back.",
    "auth.join.joiningInProgress": "Joining project…",
    "auth.join.invalidInviteLink": "Invalid invite link",
    "auth.join.networkError": "Couldn't reach the server. Check your connection and try again.",
    "auth.join.wrongEmail": "This invite was sent to a different email address.",
    "auth.join.wrongEmailInvited": "This invite is for {email}.",
    "auth.join.wrongEmailSignedInWithEmail": "You're signed in as {username} ({email}).",
    "auth.join.wrongEmailSignedIn": "You're signed in as {username}.",
    "auth.join.wrongEmailAskOwner":
      "Sign out and sign in with the invited address, or ask the project owner to add " +
      "your account \u201C{username}\u201D directly.",
    "auth.join.wrongEmailSignOut": "Sign out and use the invited address",
    "auth.join.emailUnverified": "Verify your email address to accept this invite.",
    "auth.join.emailUnverifiedInvited":
      "This invite was sent to {email}, and this account hasn\u2019t confirmed that " +
      "address yet.",
    "auth.join.emailUnverifiedBody":
      "This invite was sent to an email address this account hasn\u2019t confirmed yet.",
    "auth.join.emailUnverifiedNext":
      "Send yourself a verification link, open it, then come back to this invite and " +
      "accept.",
    "auth.join.noLongerValidFresh":
      "This invite link is no longer valid. Ask the project owner for a fresh link.",
    "auth.join.loadingDetails": "Loading invitation details…",
    "auth.join.initializing": "Initializing…",
    // --- Invite summary card (/join/:token) ---------------------------------
    // Whole sentences, one key per case that actually renders. The first pass
    // extracted this card as fragments ("Project:", "Invited by", "You'll join
    // as", "invitation sent to") glued together in JSX with hardcoded English
    // spacing, em dashes and full stops — which froze English word order into the
    // component and dropped the deliberate "You'll"/"you'll" case flip that kept
    // the sentence grammatical after an "Invited by X — " opening. Burmese and
    // Arabic both need to reorder these, so the combinatorial cost (inviter ×
    // one-or-many projects × bound email) is paid in key count instead.
    "auth.join.summarySingle": "Project: {project}",
    "auth.join.summarySingleInWorkspace": "Project: {project} in {workspace}",
    "auth.join.summaryMulti": plural({ other: "You're invited to {count} projects:" }),
    "auth.join.summaryMultiInWorkspace": plural({
      other: "You're invited to {count} projects in {workspace}:",
    }),
    "auth.join.archivedProject": "{project} (archived)",
    "auth.join.roleLineSingle": "You'll join as {role}.",
    "auth.join.roleLineSingleEmail": "You'll join as {role} — invitation sent to {email}.",
    "auth.join.roleLineSingleInviter": "Invited by {inviter} — you'll join as {role}.",
    "auth.join.roleLineSingleInviterEmail":
      "Invited by {inviter} — you'll join as {role} — invitation sent to {email}.",
    "auth.join.roleLineEach": "You'll join each as {role}.",
    "auth.join.roleLineEachEmail": "You'll join each as {role} — invitation sent to {email}.",
    "auth.join.roleLineEachInviter": "Invited by {inviter} — you'll join each as {role}.",
    "auth.join.roleLineEachInviterEmail":
      "Invited by {inviter} — you'll join each as {role} — invitation sent to {email}.",

    // --- Verify email (/verify-email) ---------------------------------------
    "auth.verifyEmail.missingToken": "This verification link is incomplete.",
    "auth.verifyEmail.verificationFailed": "Verification failed.",
    "auth.verifyEmail.verifying": "Verifying your email…",
    "auth.verifyEmail.verified": "Email verified",
    "auth.verifyEmail.confirmedBody": "Thanks — your email address is confirmed.",
    "auth.verifyEmail.goToApp": "Go to Aquilla",
    "auth.verifyEmail.couldntVerify": "Couldn't verify",
    "auth.verifyEmail.statusVerified": "Email verified",
    "auth.verifyEmail.statusUnverified": "Email not verified",
    "auth.verifyEmail.unverifiedWhy":
      "Verify this address so teammates can add you to a project by email.",
    "auth.verifyEmail.sendLink": "Send verification link",
    "auth.verifyEmail.sending": "Sending…",
    "auth.verifyEmail.linkSent": "Verification link sent to {email}. Open it to confirm this address.",
    "auth.verifyEmail.already_verified": "This address is already verified.",
    "auth.verifyEmail.rate_limited":
      "Too many verification emails were sent. Try again later.",
    "auth.verifyEmail.email_delivery_unavailable":
      "We could not send the verification email. Try again later.",
    "auth.verifyEmail.sendFailed": "We could not send the verification email. Try again.",
    "auth.verifyEmail.stillUsable":
      "You can still use Aquilla — verification isn't required to sign in.",

    // --- Marketing demo auto-login (/__marketing/login) ---------------------
    "auth.marketingLogin.unavailable": "Demo is unavailable in this environment.",
    "auth.marketingLogin.loading": "Loading the Aquilla demo…",
    "auth.marketingLogin.settingUp": "Setting up a curated project for you.",

    // --- Session-expired banner (global) ------------------------------------
    "auth.sessionExpired.message": "Your session expired.",
    "auth.sessionExpired.signInAgain": "Log in again",
    "auth.sessionExpired.continueSuffix": "to continue.",
  },
  context: {
    _context: {
      description:
        "Pre-authentication and account-access screens: sign-in, password reset, " +
        "email verification, invite/join links, and the deep-link PIN flow used in " +
        "surveillance-sensitive contexts. For most translators this is the very first " +
        "screen Aquilla ever shows them, so wording should be plain and welcoming — " +
        "avoid jargon and assume the reader has never used the product before.",
      screenshot: "auth",
    },
    keys: {
      "auth.security.protectionEnabled": { description: "Login settings security status, dialog title, or environment availability explanation." },
      "auth.security.manageProtection": { description: "Login settings security status, dialog title, or environment availability explanation." },
      "auth.security.saveRecoveryCodes": { description: "Login settings security status, dialog title, or environment availability explanation." },
      "auth.methods.previewDisabled": { description: "Login settings security status, dialog title, or environment availability explanation." },

      "auth.security.linkFromSettings": { description: "Google linking for an existing account with extra settings verification enabled." },
      "auth.security.turnOffWarning": { description: "Warning before removing the optional authenticator protection from account settings." },
      "auth.security.wrongPassword": { description: "Incorrect current password during an authenticated login-method change." },
      "auth.security.resetVerification": { description: "Password recovery requires the enabled account security factor." },
      "auth.security.verify": { description: "Confirm the authenticator or recovery code." },
      "auth.security.notNow": { description: "Dismiss the optional backup-password offer." },
      "auth.security.enableProtection": { description: "Start optional authenticator protection for login settings." },
      "auth.security.authenticatorCode": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.unableToLoadSecuritySettingsTryAgain": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.tooManyAttemptsWaitFiveMinutesAndTry": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.verificationFailedOrExpiredCheckYourPasswordOr": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.protectYourLoginSettings": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.useAnAuthenticatorAppToApproveChangesTo": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.reloadSecuritySettings": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.verifyWithYourAuthenticatorAppToManageYour": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.recoveryCode": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.useAnAuthenticatorCode": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.useARecoveryCode": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.confirmAuthenticator": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.turnOffProtection": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.replaceRecoveryCodes": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.currentAquillaPassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.setUpWithYourPassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.verifyWithGoogleInstead": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.continueAfterGoogleVerification": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.authenticatorSetupIsUnavailableInThisEnvironment": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.scanThisQRCodeInYourAuthenticatorApp": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.authenticatorSetupQRCode": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.copySetupKey": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.saveTheseRecoveryCodesSomewhereSeparateFromYour": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.copyRecoveryCodes": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.iSavedMyRecoveryCodes": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.done": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.verifyYourLoginSettingsAgainBeforeContinuing": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.verifyYourCurrentPasswordOrGoogleAccountThen": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.manageYourPassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.addABackupPassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.setAnAquillaPasswordSoYouCanStill": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.currentPassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.verifyWithGoogle": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.newAquillaPassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.confirmNewPassword": { description: "Second entry of the new Aquilla password on login methods. It must match before the password is saved. Aquilla is a product name." },
      "auth.security.passwordsDoNotMatch": { description: "Shown on login methods when the new password and its confirmation differ. Nothing has been saved." },
      "auth.security.changePassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.setAPassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.removingYourPasswordMeansYoullNeedGoogleTo": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.iWantToRemoveMyAquillaPassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.removePassword": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.googleVerificationFailedReturnToLoginMethodsAnd": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.verifyingYourGoogleAccount": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.backToLoginMethods": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },
      "auth.security.verifyWithYourAuthenticatorAppOrARecovery": { description: "Account login-method security settings and recovery. Aquilla and Google are product names." },

      "auth.emailChange.accountChanged": { description: "Email change proof was invalidated by a concurrent account update." },
      "auth.emailChange.admin_verification_required": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.administrator_coordination_required": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.destination_dev_access_required": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.email_unavailable": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.email_unchanged": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.incorrect_password": { description: "Incorrect existing Aquilla password when changing account email." },
      "auth.emailChange.ownership_proof_required": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.email_delivery_unavailable": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.invalid_or_expired_code": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.rate_limited": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.restart": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.networkError": { description: "Network failure or timeout during email change." },
      "auth.emailChange.serviceUnavailable": { description: "Email change endpoint is unavailable on the server." },
      "auth.emailChange.sessionRequired": { description: "Session rejected during email change." },
      "auth.emailChange.failed": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.password_required": { description: "Password prerequisite for a verified email change." },
      "auth.emailChange.unlinkWarning": { description: "Warn that confirming an email change removes Google login." },
      "auth.emailChange.success": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.intro": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.code": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.address": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.password": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.google": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.back": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.sent": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.expiry": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.confirm": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.send": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.googleFailed": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.title": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.action": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },
      "auth.emailChange.accountEmail": { description: "Verified account email change in login-method settings. Aquilla and Google are product names." },

      "auth.methods.title": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.description": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.passwordSet": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.passwordMissing": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.connected": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.notConnected": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.connect": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.disconnect": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.resetPassword.networkRetry": { description: "Retryable connection failure during password recovery; does not imply the reset link is invalid." },
      "auth.methods.disconnectNote": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.lastMethod": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.resetPassword": { description: "Action to send an email reset link for an existing Aquilla password from account settings." },
      "auth.methods.setPassword": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.refresh": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.failed": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.unavailable": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.accountChanged": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.connectNote": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.connectFailed": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.methods.back": { description: "Account login-method management. Aquilla and Google are product names; do not translate them." },
      "auth.google.continue": { description: "Google OAuth continue text. First-party login UI; no automatic provider contact." },
      "auth.google.or": { description: "Divider between Google login and the username/password form. Indicates alternative login methods, not a sequence of required steps." },
      "auth.google.redirecting": { description: "Google OAuth redirecting text. First-party login UI; no automatic provider contact." },
      "auth.google.privacy": { description: "Google OAuth privacy text. First-party login UI; no automatic provider contact." },
      "auth.google.startFailed": { description: "Google OAuth startFailed text. First-party login UI; no automatic provider contact." },
      "auth.google.desktopUnsupported": { description: "Desktop cannot complete the web OAuth callback; web login does not sign the desktop app in." },
      "auth.google.privateSession": { description: "Optional private browser session for Google login on compatible desktop builds." },
      "auth.google.desktopWaitingTitle": { description: "Status while desktop Google authentication is pending." },
      "auth.google.desktopClosed": { description: "The user dismissed the desktop Google sign-in window." },
      "auth.google.desktopExpired": { description: "The desktop Google login attempt expired." },
      "auth.google.desktopWaitingHint": { description: "Instructions while waiting for Google authentication." },
      "auth.google.cancelAndSwitch": { description: "Cancel the pending Google login and show other login methods." },
      "auth.google.desktopWaiting": { description: "Desktop waiting for system-browser Google sign-in; cancellation invalidates the local attempt." },
      "auth.google.browserOpenFailed": { description: "Native system browser failed to open for Google login." },
      "auth.google.startOrigin": { description: "OAuth start request rejected because the app origin is not allowed. Do not blame storage or network." },
      "auth.google.startOffline": { description: "Actionable Google login start failure: startOffline. Do not imply the user has an Aquilla password." },
      "auth.google.startStorage": { description: "Actionable Google login start failure: startStorage. Do not imply the user has an Aquilla password." },
      "auth.google.startTimeout": { description: "Actionable Google login start failure: startTimeout. Do not imply the user has an Aquilla password." },
      "auth.google.startNetwork": { description: "Actionable Google login start failure: startNetwork. Do not imply the user has an Aquilla password." },
      "auth.google.startRateLimited": { description: "Actionable Google login start failure: startRateLimited. Do not imply the user has an Aquilla password." },
      "auth.google.startService": { description: "Actionable Google login start failure: startService. Do not imply the user has an Aquilla password." },
      "auth.google.chooseUsername": { description: "Google OAuth chooseUsername text. First-party login UI; no automatic provider contact." },
      "auth.google.linkTitle": { description: "Google OAuth linkTitle text. First-party login UI; no automatic provider contact." },
      "auth.google.usernameNote": { description: "Google OAuth usernameNote text. First-party login UI; no automatic provider contact." },
      "auth.google.legacyNote": { description: "Explains the legacy Codex migration before linking Google." },
      "auth.google.codexPassword": { description: "Password for an existing Codex account." },
      "auth.google.linkNote": { description: "Google OAuth linkNote text. First-party login UI; no automatic provider contact." },
      "auth.google.passwordLabel": { description: "Password of the existing Aquilla account, requested to link Google login. Aquilla is the product name; do not translate it." },
      "auth.google.linkSubmit": { description: "Google OAuth linkSubmit text. First-party login UI; no automatic provider contact." },
      "auth.google.cancelled": { description: "Google OAuth cancelled text. First-party login UI; no automatic provider contact." },
      "auth.google.invalidPassword": { description: "Google OAuth invalidPassword text. First-party login UI; no automatic provider contact." },
      "auth.google.identityTaken": { description: "Google OAuth identityTaken text. First-party login UI; no automatic provider contact." },
      "auth.settings.loginRequired": { description: "Centered signed-out account settings heading." },
      "auth.settings.loginDescription": { description: "Signed-out guidance shared by account preference pages." },
      "auth.google.checkingAvailability": { description: "First-party availability check; button stays visible and disabled until ready." },
      "auth.google.previewDisabled": { description: "Explains intentionally disabled Google button in CI previews; password login still requires dev access." },
      "auth.google.notConfigured": { description: "Google explicitly disabled by this environment, not a network failure." },
      "auth.google.unavailable": { description: "First-party Google login recovery message; retry never contacts Google automatically." },
      "auth.google.retryAvailability": { description: "First-party Google login recovery message; retry never contacts Google automatically." },
      "auth.google.rateLimited": { description: "First-party Google login recovery message; retry never contacts Google automatically." },
      "auth.google.sessionFailed": { description: "First-party Google login recovery message; retry never contacts Google automatically." },
      "auth.google.expired": { description: "First-party Google login recovery message; retry never contacts Google automatically." },
      "auth.google.unavailableRestart": { description: "First-party Google login recovery message; retry never contacts Google automatically." },
      "auth.google.failed": { description: "Google OAuth failed text. First-party login UI; no automatic provider contact." },
      "auth.google.back": { description: "Google OAuth back text. First-party login UI; no automatic provider contact." },
      "auth.login.previewAccessRestricted": { description: "CI preview access refusal; previews use the same dev access list." },
      "auth.login.devAccessRestricted": { description: "Development site access refusal; ask the Aquilla team for dev access." },
      "auth.login.title": {
        description:
          "Heading of the sign-in form. Short imperative/label phrase naming the " +
          "action of the whole page, not a greeting.",
      },
      "auth.login.usernameLabel": {
        description:
          "Form label above the username/email field on the sign-in form. The field " +
          "accepts either identifier, so avoid a translation that implies only one is " +
          "valid.",
      },
      "auth.login.passwordLabel": {
        description:
          "Form label above the password field on the sign-in form. Must read as " +
          "exactly 'Password', not a variant like 'Your password' — a show/hide toggle " +
          "sits beside the field and has its own separate label.",
      },
      "auth.login.forgotPasswordLink": {
        description:
          "Small text-button beside the password label that switches the form to the " +
          "password-recovery flow. Phrased as a question in English; keep it short " +
          "enough to sit inline with the label.",
        maxLength: 30,
      },
      "auth.login.submitDefault": {
        description:
          "Primary submit button on the sign-in form in its resting state. Imperative, " +
          "matches the page heading.",
      },
      "auth.login.submitSigningIn": {
        description:
          "Submit button label while the sign-in request is in flight (normal, fast " +
          "path). Present continuous, ends with an ellipsis glyph (…).",
      },
      "auth.login.submitMigrating": {
        description:
          "Submit button label shown instead of 'Signing in…' the first time a " +
          "legacy account signs in and the server is migrating it in the background — " +
          "this path is slower than a normal sign-in. Present continuous, ends with an " +
          "ellipsis glyph (…).",
      },
      "auth.login.migratingNote": {
        description:
          "Small status paragraph shown under the submit button only during the " +
          "first-time account migration described above, so the user understands why " +
          "sign-in is taking longer than usual. Announced to screen readers via " +
          "aria-live.",
      },
      "auth.login.newHerePrefix": {
        description:
          "Short question introducing the 'Create an account' link/button to a " +
          "signed-out user who doesn't have an Aquilla account yet. Appears on both " +
          "the sign-in page and the invite-landing page's inline sign-up prompt.",
      },
      "auth.login.createAccountLink": {
        description:
          "Link or button that switches from signing in to creating a new account. Used on " +
          "the sign-in page, on the invite landing page, and in the account dialog — same " +
          "intent everywhere: start the sign-up flow.",
      },
      "auth.login.aquillaUsernameLabel": {
        description:
          "Form label above the identifier field on the sign-in form that appears " +
          "inside the import flow, where the reader signs into their main Aquilla " +
          "account so a project can be pulled from it. The product name is in the " +
          "label deliberately, because the same flow also asks for credentials " +
          "belonging to other services, and it must be left exactly as it is. The " +
          "field accepts either a username or an email address, so avoid wording " +
          "that implies only one of the two will work.",
      },
      "auth.login.offlineNotice": {
        description:
          "Notice telling the reader their device has no network connection, so " +
          "signing in cannot be attempted until it is back. It appears as a grey " +
          "banner above both the sign-in form and the account-creation form while " +
          "the device is offline, and the same wording is shown as the form-level " +
          "error if the reader presses the sign-in button anyway. A short sentence " +
          "with no closing full stop; the dash separates the current state from " +
          "what to do about it.",
      },
      "auth.signup.failedGeneric": {
        description:
          "Form-level error shown when account creation fails for a reason that " +
          "isn't a specific, safe-to-show field validation (network problem, " +
          "server error). Never includes raw server diagnostics.",
      },
      "auth.signup.usernameLabel": {
        description:
          "Form label above the field where someone creating a new account chooses " +
          "the name they will sign in with from then on. A single-word noun naming " +
          "the account's own identifier — not an instruction, and not the person's " +
          "real or display name.",
      },
      "auth.signup.usernameTooShort": {
        description:
          "Validation error under the sign-up username field when the chosen name " +
          "is shorter than the three-character minimum. The number is a fixed rule " +
          "rather than a substituted value, so keep it in the sentence.",
      },
      "auth.signup.usernameTooLong": {
        description:
          "Validation error under the sign-up username field when the chosen name " +
          "exceeds the fifty-character ceiling the field enforces. Mirror of " +
          "auth.signup.usernameTooShort, so keep the two phrased as a pair.",
      },
      "auth.signup.passwordRequired": {
        description:
          "Validation error under the sign-up password field when it was left " +
          "empty. States that the field must be filled in, without saying anything " +
          "about how strong the password has to be.",
      },
      "auth.signup.passwordContainsEmail": {
        description:
          "Validation error under the sign-up password field when the password " +
          "repeats the name part of the email address being registered, which would " +
          "make it trivially guessable. States the rule that was broken.",
      },
      "auth.signup.checklistNotContainsEmail": {
        description:
          "One requirement in the live checklist under the sign-up password field, " +
          "which ticks green as the reader types. Phrased as the condition being " +
          "met rather than as an error — the companion requirement is " +
          "auth.resetPassword.checklistMinLength ('At least 8 characters'), so " +
          "match its clipped, label-like register rather than writing a sentence.",
      },
      "auth.signup.submitCreating": {
        description:
          "Submit button label on the sign-up form while the account is being " +
          "created on the server. Present continuous, ends with an ellipsis glyph " +
          "(…), and replaces auth.signup.submitDefault in place — so keep it close " +
          "to that label's length to stop the button resizing mid-request.",
      },
      "auth.signup.submitDefault": {
        description:
          "Submit button of the sign-up form, in its resting state. An imperative " +
          "naming the act of registering a new account. Distinct from " +
          "auth.login.createAccountLink, which is the link that merely opens this " +
          "form from the sign-in page; this one actually creates the account.",
      },
      "auth.signup.identityTaken": {
        description:
          "Form-level message shown when account creation is refused because the " +
          "username or email is already spoken for (AQU-1345). Deliberately says " +
          "the SAME thing whether the identity already exists in this app or only " +
          "in Codex, the companion product whose accounts are migrated on first " +
          "sign-in — the sign-up form must not become a way to tell which system " +
          "owns a name. Not an error to correct so much as a redirection: the way " +
          "forward is to sign in instead, which is what the companion " +
          "auth.login.submitDefault button beneath it does. 'Codex' is a product name " +
          "— never translate it.",
      },
      "auth.signup.failedWithDetail": {
        description:
          "Form-level error shown when account creation fails validation (e.g. " +
          "username or email already taken, password rejected). {detail} is the " +
          "server's own short explanation of what's wrong, which IS shown here — " +
          "unlike auth.signup.failedGeneric — because it's the only way the user " +
          "learns which field to fix. The server always answers in English " +
          "regardless of the UI locale, so this sentence's frame is translated " +
          "but the substituted detail is not.",
        placeholders: {
          detail: "Short server-supplied validation reason, e.g. 'username already taken'. Always English, never translated by this key.",
        },
      },
      "auth.resetPassword.title": {
        description:
          "Names the action the whole password-reset form performs, as its heading. Shared " +
          "by the /reset-password page, the sign-in page's 'forgot password' mode, and the " +
          "same form when it opens as a dialog from the account menu.",
      },
      "auth.resetPassword.setupTitle": {
        description:
          "Heading of the /reset-password page when it is opened from the email sent to someone whose account " +
          "was created for them by their organization: they are choosing a first password, not resetting one.",
      },
      "auth.resetPassword.accountPrefix": {
        description:
          "Label word before the username on the reset-password page, e.g. " +
          "'Account: alice'. Keep it short — the username follows immediately after.",
      },
      "auth.resetPassword.verifyingLink": {
        description:
          "Momentary status text shown while the app checks whether the password-" +
          "reset link in the URL is still valid, before either the new-password form " +
          "or the expired-link recovery view appears.",
      },
      "auth.resetPassword.saved": {
        description: "Heading when the password change succeeded but automatic login failed.",
      },
      "auth.resetPassword.loginAgain": {
        description: "Next step after automatic login failed following a successful password change.",
      },
      "auth.resetPassword.tokenWarning": {
        description: "Warning above the password field on the reset page.",
      },
      "auth.resetPassword.tokensRevoked": {
        description: "Confirmation after a successful password reset.",
      },
      "auth.resetPassword.newPasswordLabel": {
        description: "Form label above the new-password field on a valid reset link.",
      },
      "auth.resetPassword.checklistMinLength": {
        description:
          "One line of a live password-requirements checklist, shown with a check or " +
          "cross icon beside it as the user types. States the minimum length rule.",
      },
      "auth.resetPassword.checklistStrengthPrefix": {
        description:
          "Label before the live password-strength word, e.g. 'Strength: Strong'. The " +
          "{strength} value is one of auth.resetPassword.strengthWeak, .strengthMedium " +
          "or .strengthStrong, already translated.",
        placeholders: {
          strength: "The strength word, already translated: Weak, Medium or Strong.",
        },
      },
      "auth.resetPassword.strengthWeak": {
        description:
          "How strong the password being typed is, shown after 'Strength:' under the new-password " +
          "field and on the sign-up form. The lowest of three: Weak, Medium, Strong. Agree with " +
          "the word used for 'Strength' or 'password' as your language needs.",
        maxLength: 16,
      },
      "auth.resetPassword.strengthMedium": {
        description:
          "How strong the password being typed is, shown after 'Strength:'. The middle of three: " +
          "Weak, Medium, Strong.",
        maxLength: 16,
      },
      "auth.resetPassword.strengthStrong": {
        description:
          "How strong the password being typed is, shown after 'Strength:'. The highest of three: " +
          "Weak, Medium, Strong.",
        maxLength: 16,
      },
      "auth.resetPassword.submitSetting": {
        description:
          "Submit button label on the new-password form while the request is in " +
          "flight. Present continuous, ends with an ellipsis glyph (…).",
      },
      "auth.resetPassword.submitDefault": {
        description: "Submit button on the new-password form in its resting state.",
      },
      "auth.resetPassword.emailRequired": {
        description:
          "Inline validation error on the recovery form's email field when it is " +
          "submitted empty.",
      },
      "auth.resetPassword.emailInvalid": {
        description:
          "Inline validation error on the recovery form's email field when the value " +
          "isn't a well-formed email address.",
      },
      "auth.resetPassword.passwordTooShort": {
        description:
          "Inline validation error on the new-password field when the password is " +
          "shorter than the minimum length.",
      },
      "auth.resetPassword.failedToReset": {
        description:
          "Fallback form-level error shown when setting the new password fails for a " +
          "reason the server didn't describe in a friendlier message.",
      },
      "auth.resetPassword.failedToSend": {
        description:
          "Fallback form-level error shown when requesting a fresh reset-link email " +
          "fails for a reason the server didn't describe in a friendlier message.",
      },
      "auth.resetPassword.tokenNoLongerValid": {
        description:
          "Error shown when submitting a new password fails because the reset " +
          "token became invalid or expired between page load and submit (a race " +
          "with the initial token check). Tells the user what to do next.",
      },
      "auth.resetPassword.expiredBody": {
        description:
          "Opening sentence of the notice shown when a reset link is expired or " +
          "invalid, explaining what to do next. Continues inline with either a period " +
          "or, when the username is known, ' for account <name>.' — keep this " +
          "fragment able to lead into that continuation.",
      },
      "auth.resetPassword.expiredForAccount": {
        description:
          "Mid-sentence connector inserted only when the expired link's username is " +
          "known, forming '…request a new one for account <name>.' Lowercase, no " +
          "surrounding punctuation.",
      },
      "auth.resetPassword.sentPrefix": {
        description:
          "Opening fragment of the confirmation shown after a new reset-link email is " +
          "requested; the recipient's email address (bolded) is inserted right after " +
          "this text, e.g. '<this text> alice@example.com. <suffix>'.",
      },
      "auth.resetPassword.sentSuffix": {
        description:
          "Closing sentence of the reset-link-sent confirmation, following the email " +
          "address inserted after auth.resetPassword.sentPrefix.",
      },
      "auth.resetPassword.backToApp": {
        description:
          "Link back to the main app, shown on the expired-link recovery view before " +
          "and after requesting a new link.",
      },
      "auth.resetPassword.requestNewLink": {
        description:
          "Submit button on the expired-link recovery form that requests a fresh " +
          "reset-password email.",
      },
      "auth.resetPassword.sending": {
        description:
          "Submit button label on the recovery form while the new reset-link email is " +
          "being requested. Present continuous, ends with an ellipsis glyph (…).",
      },
      "auth.login.submitLoggingIn": {
        description:
          "Submit button label on the import flow's sign-in form while the " +
          "credentials are being checked. Present continuous, ends with an ellipsis " +
          "glyph (…). Keep it consistent with common.logIn and auth.login.submitDefault.",
      },
      "auth.login.sessionLoadFailed": {
        description:
          "Recoverable error shown instead of the login form when IndexedDB did not " +
          "return the browser's saved account envelope. Reassure the user that this " +
          "does not mean their accounts were deleted; a Retry button follows it.",
      },
      "auth.resetPassword.submitSendLink": {
        description:
          "Submit button of the password-recovery form in its resting state, naming " +
          "what pressing it sends: an email containing a link that lets the reader " +
          "choose a new password. Imperative. auth.resetPassword.sending replaces it " +
          "while the request is in flight.",
      },
      "auth.resetPassword.backToLogin": {
        description:
          "Button that abandons the password-recovery form and returns the reader " +
          "to the sign-in form. It appears twice on this one surface: as a bordered " +
          "button after the reset email has been sent, and as a quiet button below " +
          "the send button while the form is still being filled in. A short " +
          "imperative navigation label, so keep it brief enough for a full-width " +
          "button.",
      },
      "auth.resetPassword.emailFieldHint": {
        description:
          "Helper sentence directly under the email field on the password-recovery " +
          "form, telling the reader what will happen after they submit it. A " +
          "complete sentence spoken by the product in the first person plural — not " +
          "a field label, not an error, and not a button.",
      },
      "auth.resetPassword.linkSentIfAccountExists": {
        description:
          "Confirmation paragraph that replaces the password-recovery form once the " +
          "request has been sent. Worded conditionally on purpose, so it never " +
          "reveals whether an account actually exists for that address — keep that " +
          "hedge in translation. Two sentences: the first states the conditional " +
          "outcome, the second tells the reader to open their inbox and follow the " +
          "link. Not a heading and not an error.",
        placeholders: {
          email:
            "The email address the reader typed into the recovery form, rendered in " +
            "medium weight inside the sentence. Do not translate the substituted value.",
        },
      },
      "auth.accessLink.title": {
        description:
          "Heading of the PIN-entry landing page reached via a per-user access link " +
          "(/link/:token) — a link-plus-PIN flow used for translators working in " +
          "surveillance-sensitive contexts on a browser that keeps no session.",
      },
      "auth.accessLink.ariaLabel": {
        description:
          "Accessible name of the PIN-entry form for screen-reader users; not " +
          "visibly rendered.",
      },
      "auth.accessLink.instructions": {
        description:
          "One-line instruction under the heading, telling the user what the PIN is " +
          "for and where they got it.",
      },
      "auth.accessLink.pinLabel": {
        description: "Form label for the PIN input field. Very short — a numeric code.",
        maxLength: 12,
      },
      "auth.accessLink.submitOpening": {
        description:
          "Submit button label while the PIN is being redeemed. Present continuous, " +
          "ends with an ellipsis glyph (…).",
      },
      "auth.accessLink.submitDefault": {
        description: "Submit button in its resting state, before the PIN is submitted.",
      },
      "auth.accessLink.genericError": {
        description:
          "The ONLY error message this page ever shows, deliberately identical " +
          "whether the link is unknown, expired, revoked, or the PIN was simply wrong " +
          "— by design, so an attacker guessing PINs against a valid link learns " +
          "nothing from the response. Do not translate this in a way that implies a " +
          "more specific cause.",
      },
      "auth.join.invitedTitle": {
        description:
          "Card heading on the invite-landing page while the invite is still being " +
          "previewed or confirmed, for a not-yet-a-member visitor.",
      },
      "auth.join.joiningTitle": {
        description:
          "Card heading on the invite-landing page once the visitor has clicked " +
          "Accept and the membership is being created.",
      },
      "auth.join.couldntLoad": {
        description:
          "Error heading shown when the invite preview couldn't be fetched due to a " +
          "network problem (as opposed to the invite itself being invalid).",
      },
      "auth.join.checkConnection": {
        description: "One-line detail under auth.join.couldntLoad suggesting what to do.",
      },
      "auth.join.alreadyUsedTitle": {
        description:
          "Error heading shown when the invite link has already been redeemed by " +
          "someone (it is single-use).",
      },
      "auth.join.alreadyUsedBody": {
        description: "Explanatory detail under auth.join.alreadyUsedTitle.",
      },
      "auth.join.expiredTitle": {
        description: "Error heading shown when the invite link has passed its expiry date.",
      },
      "auth.join.expiredBody": {
        description: "Explanatory detail under auth.join.expiredTitle.",
      },
      "auth.join.invalidTitle": {
        description:
          "Generic error heading for an invite link that isn't valid for any other " +
          "specific, distinguishable reason.",
      },
      "auth.join.invalidBody": {
        description: "Explanatory detail under auth.join.invalidTitle.",
      },
      "auth.join.tryAgain": {
        description:
          "Retry button shown only after a network failure loading the invite " +
          "preview; reloads the page.",
      },
      "auth.join.backToProjects": {
        description:
          "Button that navigates away from a failed or declined invite flow back to " +
          "the user's project list.",
      },
      "auth.join.acceptInvitation": {
        description:
          "Primary button a signed-in user clicks to actually join the project(s) an " +
          "invite grants access to. Membership changes only on this explicit click.",
      },
      "auth.join.notNow": {
        description:
          "Secondary button beside auth.join.acceptInvitation that declines to accept " +
          "right now and returns to the user's projects, without invalidating the " +
          "invite.",
      },
      "auth.join.sessionExpiredNotice": {
        description:
          "Reassuring note shown when a signed-in user's stored session has expired " +
          "on the invite-landing page, so they understand they're being asked to sign " +
          "in again — not that the invite failed.",
      },
      "auth.join.alreadyHaveAccount": {
        description:
          "Short question introducing the 'Log in' link beside it, for a visitor who " +
          "already has an account. Shown under the sign-up form on the invite-landing page " +
          "and under the sign-up form in the account dialog.",
      },
      "auth.join.emailPrefilledNote": {
        description:
          "Helper text shown above the inline sign-up form when the invite is bound " +
          "to a specific email address, which the form pre-fills. Reassures the user " +
          "the field is still editable.",
      },
      "auth.join.emailUnboundNote": {
        description:
          "Helper text shown above the inline sign-up form when the invite link is " +
          "an anyone-with-the-link invite with no bound email, so the empty email " +
          "field doesn't look like a bug.",
      },
      "auth.join.postAuthNote": {
        description:
          "Small reassurance under the inline auth form explaining that after " +
          "signing in the user returns straight to this page to confirm joining — " +
          "they don't need to re-open the invite link.",
      },
      "auth.join.joiningInProgress": {
        description:
          "Status text shown briefly while the accept-invite request is in flight, " +
          "beside a spinner.",
      },
      "auth.join.invalidInviteLink": {
        description:
          "Error message shown when the invite URL itself is malformed and carries no " +
          "token at all (distinct from a token that resolves but is expired/used).",
      },
      "auth.join.networkError": {
        description:
          "Error shown when accepting the invite (after clicking " +
          "auth.join.acceptInvitation) fails due to a network problem, as opposed to " +
          "the invite being rejected by the server.",
      },
      "auth.join.wrongEmail": {
        description:
          "Error shown when accepting fails because the invite is bound to a " +
          "different email address than the signed-in account's. Fallback for " +
          "a server that does not name the invited address; otherwise " +
          "auth.join.wrongEmailInvited is shown.",
      },
      "auth.join.wrongEmailInvited": {
        description:
          "Headline of the email-mismatch rejection, naming the address the " +
          "invite was minted for. {email} is already masked by the server " +
          "(for example 'n…a@proton.me') and is rendered in bold.",
        placeholders: { email: "The masked invited address, rendered as bold markup." },
      },
      "auth.join.wrongEmailSignedInWithEmail": {
        description:
          "Second line of the email-mismatch rejection, naming the account " +
          "the person is signed in as. {username} is shown in full and bold " +
          "(it is what a project owner needs to add them directly); {email} " +
          "is that account's own address, masked before display.",
        placeholders: {
          username: "The signed-in username, rendered as bold markup.",
          email: "The signed-in account's masked email address.",
        },
      },
      "auth.join.wrongEmailSignedIn": {
        description:
          "Same as auth.join.wrongEmailSignedInWithEmail, for a session that " +
          "carries no email claim — the username alone.",
        placeholders: { username: "The signed-in username, rendered as bold markup." },
      },
      "auth.join.wrongEmailAskOwner": {
        description:
          "The two ways out of an email-mismatch rejection: sign in with the " +
          "invited address, or have the project owner add this account by its " +
          "username. {username} is quoted by the template.",
        placeholders: { username: "The signed-in username, quoted by the template." },
      },
      "auth.join.wrongEmailSignOut": {
        description:
          "Button on the email-mismatch rejection that signs the person out " +
          "so they can sign back in with the address the invite was sent to.",
      },
      "auth.join.emailUnverified": {
        description:
          "Heading on the join page when accepting was refused because the signed-in " +
          "account has never confirmed the email address the invite was sent to. The " +
          "account is the right one \u2014 this is not the wrong-address rejection " +
          "(auth.join.wrongEmail).",
      },
      "auth.join.emailUnverifiedInvited": {
        description:
          "Detail under auth.join.emailUnverified. {email} is the signed-in account's " +
          "own address, masked (\u201Cn\u2026a@proton.me\u201D) and rendered inline " +
          "\u2014 never translate, transliterate or reformat it.",
        placeholders: {
          email:
            "The signed-in account's own email address, masked. It is also the address " +
            "the invite was sent to, which is why the invite matched this account at all.",
        },
      },
      "auth.join.emailUnverifiedBody": {
        description:
          "Stands in for auth.join.emailUnverifiedInvited when the session carries no " +
          "email address to name.",
      },
      "auth.join.emailUnverifiedNext": {
        description:
          "One line under auth.join.emailUnverified saying what to do: use the send " +
          "button below it, open the emailed link, then return here and accept. Makes " +
          "clear that verifying alone does not join the project.",
      },
      "auth.join.noLongerValidFresh": {
        description:
          "Error shown when accepting an invite fails for a definitive server reason " +
          "(used/expired/unknown token) discovered at accept time, distinct from the " +
          "similar-sounding preview-time errors above — tells the user to ask for a " +
          "brand-new link.",
      },
      "auth.join.loadingDetails": {
        description:
          "Placeholder text shown in place of the invite summary while it is still " +
          "loading.",
      },
      "auth.join.initializing": {
        description: "Placeholder text for the brief instant before any other state applies.",
      },
      "auth.join.summarySingle": {
        description:
          "First line of the invite-summary card when the invite grants exactly ONE " +
          "project and the project has no workspace. A complete labelled line naming " +
          "the project; the label's separator (the colon in English) is part of this " +
          "string, so use whatever mark your language uses — or none.",
        placeholders: { project: PROJECT_PLACEHOLDER },
      },
      "auth.join.summarySingleInWorkspace": {
        description:
          "Same first line as auth.join.summarySingle, for a one-project invite whose " +
          "project belongs to a named workspace. One sentence: name the project and " +
          "say which workspace it is in, in whatever order your language wants.",
        placeholders: {
          project: PROJECT_PLACEHOLDER,
          workspace: WORKSPACE_PLACEHOLDER,
        },
      },
      "auth.join.summaryMulti": {
        description:
          "First line of the invite-summary card when one invite grants SEVERAL " +
          "projects, which are then listed as bullets underneath. The trailing colon " +
          "is what introduces that list, so keep whatever mark your language uses to " +
          "introduce a list. Count-governed: the number and the noun it counts may " +
          "sit wherever your language needs them.",
        placeholders: { count: INVITE_COUNT_PLACEHOLDER },
      },
      "auth.join.summaryMultiInWorkspace": {
        description:
          "Same first line as auth.join.summaryMulti, for a several-project invite " +
          "where every project belongs to the same named workspace. Introduces the " +
          "bulleted project list that follows.",
        placeholders: {
          count: INVITE_COUNT_PLACEHOLDER,
          workspace: WORKSPACE_PLACEHOLDER,
        },
      },
      "auth.join.archivedProject": {
        description:
          "A project's name with a marker saying the project has since been archived, " +
          "e.g. 'Genesis (archived)'. Used wherever a project name appears in the " +
          "invite summary. The brackets are part of this string — use your language's " +
          "own convention for an aside, and put the marker where it reads naturally.",
        placeholders: { project: PROJECT_PLACEHOLDER },
      },
      "auth.join.roleLineSingle": {
        description:
          "Second line of the invite-summary card: the whole sentence telling the " +
          "visitor what role they will get in the ONE project the invite grants. This " +
          "is the variant with no inviter named and no email bound to the invite, so " +
          "it is a sentence on its own and starts one.",
        placeholders: { role: ROLE_PLACEHOLDER },
      },
      "auth.join.roleLineSingleEmail": {
        description:
          "As auth.join.roleLineSingle (ONE project, inviter unknown), plus the " +
          "address the invite was emailed to — shown so a visitor signed in under a " +
          "different address understands which account the invite expects.",
        placeholders: { role: ROLE_PLACEHOLDER, email: EMAIL_PLACEHOLDER },
      },
      "auth.join.roleLineSingleInviter": {
        description:
          "As auth.join.roleLineSingle (ONE project) but the inviter is known, so the " +
          "sentence also says who sent the invite. In English this puts 'Invited by " +
          "<name>' first, which is why 'you'll' is lowercase here and capitalised in " +
          "auth.join.roleLineSingle — order the clauses however your language prefers " +
          "and capitalise to match.",
        placeholders: { inviter: INVITER_PLACEHOLDER, role: ROLE_PLACEHOLDER },
      },
      "auth.join.roleLineSingleInviterEmail": {
        description:
          "The fullest one-project variant: who sent the invite, the role it grants, " +
          "and the address it was emailed to, in one sentence.",
        placeholders: {
          inviter: INVITER_PLACEHOLDER,
          role: ROLE_PLACEHOLDER,
          email: EMAIL_PLACEHOLDER,
        },
      },
      "auth.join.roleLineEach": {
        description:
          "Second line of the invite-summary card when the invite grants SEVERAL " +
          "projects: the same role applies to every project in the list above, which " +
          "is what English's 'each' distributes. Inviter unknown, no bound email.",
        placeholders: { role: ROLE_PLACEHOLDER },
      },
      "auth.join.roleLineEachEmail": {
        description:
          "As auth.join.roleLineEach (SEVERAL projects, one shared role, inviter " +
          "unknown) plus the address the invite was emailed to. Rare today: the " +
          "server's several-project invite preview does not yet report a bound email, " +
          "so this variant is reachable only once it does.",
        placeholders: { role: ROLE_PLACEHOLDER, email: EMAIL_PLACEHOLDER },
      },
      "auth.join.roleLineEachInviter": {
        description:
          "As auth.join.roleLineEach (SEVERAL projects, one shared role) but the " +
          "inviter is known and named. English opens with 'Invited by <name>' and so " +
          "continues in lowercase; reorder and recapitalise as your language needs.",
        placeholders: { inviter: INVITER_PLACEHOLDER, role: ROLE_PLACEHOLDER },
      },
      "auth.join.roleLineEachInviterEmail": {
        description:
          "The fullest several-project variant: who sent the invite, the one role it " +
          "grants across every listed project, and the address it was emailed to. " +
          "Rare today, for the same reason as auth.join.roleLineEachEmail.",
        placeholders: {
          inviter: INVITER_PLACEHOLDER,
          role: ROLE_PLACEHOLDER,
          email: EMAIL_PLACEHOLDER,
        },
      },
      "auth.verifyEmail.missingToken": {
        description:
          "Error shown when the email-verification link was opened without its " +
          "required token query parameter.",
      },
      "auth.verifyEmail.verificationFailed": {
        description:
          "Fallback error shown when verifying the email-confirmation token fails for " +
          "a reason the server didn't describe in a friendlier message.",
      },
      "auth.verifyEmail.verifying": {
        description: "Momentary status text shown while the verification request is in flight.",
      },
      "auth.verifyEmail.verified": {
        description:
          "Success heading shown once the email address has been confirmed. This page " +
          "is purely confirmatory — the user is never blocked from using Aquilla " +
          "regardless of verification status.",
      },
      "auth.verifyEmail.confirmedBody": {
        description: "One-line reassurance under auth.verifyEmail.verified.",
      },
      "auth.verifyEmail.goToApp": {
        description:
          "Button that returns to the main app, shown on both the success and error " +
          "outcomes of this page.",
      },
      "auth.verifyEmail.couldntVerify": {
        description: "Error heading shown when the verification link could not be processed.",
      },
      "auth.verifyEmail.statusVerified": {
        description:
          "Status line beside the account email in account settings, when the address " +
          "has been confirmed. Read-only — there is no action next to it.",
      },
      "auth.verifyEmail.statusUnverified": {
        description:
          "Status line beside the account email in account settings, when the address " +
          "has not been confirmed yet.",
      },
      "auth.verifyEmail.unverifiedWhy": {
        description:
          "One line under auth.verifyEmail.statusUnverified saying why confirming the " +
          "address matters: an unconfirmed address cannot be found by a project owner " +
          "adding members by email.",
      },
      "auth.verifyEmail.sendLink": {
        description:
          "Button in account settings that emails a fresh verification link to the " +
          "account's own address.",
      },
      "auth.verifyEmail.sending": {
        description: "Label on auth.verifyEmail.sendLink while the request is in flight.",
      },
      "auth.verifyEmail.linkSent": {
        description:
          "Confirmation after the link was emailed. {email} is the account's own email " +
          "address, rendered inline — never translate, transliterate or reformat it.",
        placeholders: {
          email:
            "The account's own email address, the only address the link is ever sent to.",
        },
      },
      "auth.verifyEmail.already_verified": {
        description:
          "Shown instead of a confirmation when the address turned out to be verified " +
          "already (for example it was confirmed in another tab).",
      },
      "auth.verifyEmail.rate_limited": {
        description:
          "Shown when the send button has been used too many times in a short period, " +
          "so no further email was sent.",
      },
      "auth.verifyEmail.email_delivery_unavailable": {
        description:
          "Shown when Aquilla could not hand the verification email to its mail " +
          "provider, so nothing was sent.",
      },
      "auth.verifyEmail.sendFailed": {
        description:
          "Generic failure for the send-verification-link button when no more specific " +
          "reason is known (e.g. the network dropped).",
      },
      "auth.verifyEmail.stillUsable": {
        description:
          "Reassurance shown under a verification failure, making clear the user can " +
          "keep using Aquilla — verification is optional, not a gate.",
      },
      "auth.marketingLogin.unavailable": {
        description:
          "Error shown on the curated public-demo auto-login page when the demo " +
          "backend isn't enabled in the current environment.",
      },
      "auth.marketingLogin.loading": {
        description:
          "Heading shown while the demo auto-login page is signing the visitor into " +
          "the curated demo project.",
      },
      "auth.marketingLogin.settingUp": {
        description:
          "Status line under auth.marketingLogin.loading while the demo session is " +
          "being prepared.",
      },
      "auth.sessionExpired.message": {
        description:
          "First sentence of the dismissible top banner shown anywhere in the app " +
          "when the user's session has expired mid-use. Followed immediately by the " +
          "auth.sessionExpired.signInAgain link and then " +
          "auth.sessionExpired.continueSuffix.",
      },
      "auth.sessionExpired.signInAgain": {
        description:
          "Inline link inside the session-expired banner that goes to /login, " +
          "preserving the current page so the user returns to it after signing back " +
          "in.",
      },
      "auth.sessionExpired.continueSuffix": {
        description:
          "Final fragment of the session-expired banner sentence, immediately after " +
          "the auth.sessionExpired.signInAgain link, e.g. '…Sign in again <this text>'",
      },
    },
  },
  surfaces: [
    {
      id: "auth",
      title: "Log in",
      route: "/login",
      notes:
        "Pre-authentication sign-in screen — the first screen a new translator sees, " +
        "reached signed out with no dev-login bypass. Centered narrow-column form: " +
        "heading, username/email field, password field with a forgot-password link, " +
        "and a full-width submit button.",
    },
  ],
})
