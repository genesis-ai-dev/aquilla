'use strict';

const { apiBase, identityBase, syncBase } = require('./config');

const isAquillaUrl = (url) =>
  [syncBase(), identityBase()].some((base) => url === base || String(url).startsWith(`${base}/`));

// Only Aquilla requests carry the token. Upload & Import downloads the user's
// file from another host, and that host must never see it.
const addBearerHeader = (request, z, bundle) => {
  request.headers = request.headers || {};
  if (bundle.authData && bundle.authData.access_token && isAquillaUrl(request.url)) {
    request.headers.Authorization = `Bearer ${bundle.authData.access_token}`;
  }
  request.headers.accept = request.headers.accept || 'application/json';
  return request;
};

// The API's error envelope is `{ error: { code, message, details? } }`.
const errorBody = (response) => {
  const data = response.data;
  return data && typeof data === 'object' && data.error && typeof data.error === 'object'
    ? data.error
    : {};
};

const errorMessage = (response) =>
  String(errorBody(response).message || response.content || `HTTP ${response.status}`);

const errorDetails = (response) => errorBody(response).details || {};

const errorCode = (response) => String(errorBody(response).code || 'error');

// An expired, revoked or unknown token. The API answers 401, or 403 permission_denied
// "invalid or missing API credential" on some routes.
const isDeadCredential = (response) =>
  response.status === 401 ||
  (response.status === 403 &&
    errorCode(response) === 'permission_denied' &&
    /^invalid or missing API credential\b/i.test(errorMessage(response)));

const handleErrors = (response, z) => {
  const url = response.request && response.request.url;
  // The same middleware handles file downloads and the OAuth code exchange.
  // Neither endpoint authenticates the current Aquilla API connection.
  if (response.status >= 400 && !isAquillaUrl(url)) {
    throw new z.errors.Error('Could not download the source file. Check its URL and access permissions.', 'file_download_failed', response.status);
  }
  if (String(url).startsWith(apiBase() + '/') && isDeadCredential(response)) {
    throw new z.errors.ExpiredAuthError(
      'Aquilla no longer accepts this connection. The token may have expired or been revoked. Reconnect your Aquilla account.',
    );
  }
  // Callers that handle a status themselves (the 428 on commit) opt out.
  if (response.skipThrowForStatus) return response;
  if (response.status >= 400) {
    if (url === identityBase() + '/oauth/token' && response.data && response.data.error === 'invalid_client') {
      throw new z.errors.Error('Aquilla rejected the Zapier OAuth client (invalid_client). Contact support.', 'invalid_client', response.status);
    }
    throw new z.errors.Error(errorMessage(response), errorCode(response), response.status);
  }
  return response;
};

module.exports = { isAquillaUrl, addBearerHeader, handleErrors, errorMessage, errorCode, errorDetails };
