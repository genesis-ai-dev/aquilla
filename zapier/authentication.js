'use strict';

const { identityBase, apiBase } = require('./lib/config');

// OAuth2 auth-code + PKCE against the Aquilla identity worker. Zapier is a
// confidential client: the token exchange also sends the client secret
// (client_secret_post). New tokens last 90 days. There is no refresh token.
// Expiry or revocation can cause a 401, which the middleware maps to
// ExpiredAuthError so Zapier asks the user to reconnect.
const getAccessToken = async (z, bundle) => {
  const response = await z.request({
    url: `${identityBase()}/oauth/token`,
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: {
      grant_type: 'authorization_code',
      code: bundle.inputData.code,
      redirect_uri: bundle.inputData.redirect_uri,
      client_id: process.env.CLIENT_ID,
      client_secret: process.env.CLIENT_SECRET,
      code_verifier: bundle.inputData.code_verifier,
    },
  });
  const { access_token, expires_in } = response.data || {};
  if (typeof access_token !== 'string' || !access_token.trim() || /\s/.test(access_token) ||
      (expires_in !== undefined && (!Number.isFinite(Number(expires_in)) || Number(expires_in) <= 0))) {
    throw new z.errors.Error('Aquilla did not return a usable access token. Start the connection again.', 'invalid_token_response', 502);
  }
  return { access_token };
};

// /me proves the token works but carries no names, so look up the org name
// for the connection label ("Bible Translators Inc. (ask)").
const test = async (z) => {
  const me = (await z.request({ url: `${apiBase()}/me` })).data;
  const orgs = (await z.request({ url: `${apiBase()}/orgs` })).data;
  const list = (orgs && orgs.data) || [];
  // Modern grants carry an allowlist. The first row alone can mislabel
  // a multi-org connection, especially after a reconnect changes its scope.
  const ids = Array.isArray(me.orgIds) ? me.orgIds : me.orgId ? [me.orgId] : null;
  const org = ids ? list.find((o) => o.id === ids[0]) : list.length === 1 ? list[0] : null;
  const orgName = ids && ids.length > 1 ? `${ids.length} organizations` : (org && org.name) || 'Aquilla';
  return { ...me, orgName };
};

module.exports = {
  type: 'oauth2',
  oauth2Config: {
    authorizeUrl: {
      url: `${identityBase()}/oauth/authorize`,
      params: {
        client_id: '{{process.env.CLIENT_ID}}',
        state: '{{bundle.inputData.state}}',
        redirect_uri: '{{bundle.inputData.redirect_uri}}',
        response_type: 'code',
      },
    },
    getAccessToken,
    enablePkce: true,
    autoRefresh: false,
  },
  test,
  connectionLabel: '{{bundle.inputData.orgName}} ({{bundle.inputData.mode}})',
};
