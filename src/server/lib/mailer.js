'use strict';

/**
 * Outbound mail for setup notifications.
 *
 * The SMTP server and the recipient list are platform settings, edited in the
 * platform console — not environment variables that need a restart. Mail is
 * best-effort: a failed delivery is logged and reported to the caller, but it
 * never rolls back the change that triggered it. A registration must not fail
 * because an operator typed the wrong SMTP port.
 */

const nodemailer = require('nodemailer');
const { mailSettings } = require('./platform-settings');

/**
 * @param {object} db
 * @returns {Promise<import('nodemailer').Transporter|null>} null when not configured
 */
async function transporter(db) {
  const settings = await mailSettings(db);
  if (!settings.host || settings.adminEmails.length === 0) return null;
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    auth: settings.user ? { user: settings.user, pass: settings.password } : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 5000,
  });
}

/**
 * Send a message to the platform administrators configured in the settings.
 *
 * @param {object} db
 * @param {{subject: string, text: string, html?: string}} message
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function notifyAdmins(db, message) {
  let transport = null;
  try {
    transport = await transporter(db);
    if (!transport) return { ok: false, reason: '邮件未配置（SMTP 或管理员邮箱为空）' };
    const settings = await mailSettings(db);
    await transport.sendMail({
      from: settings.from || settings.user || 'noreply@localhost',
      to: settings.adminEmails.join(', '),
      subject: `[${settings.platformName}] ${message.subject}`,
      text: message.text,
      html: message.html,
    });
    return { ok: true };
  } catch (error) {
    console.warn('[mail] delivery to platform administrators failed:', error.message);
    return { ok: false, reason: error.message };
  } finally {
    if (transport) transport.close();
  }
}

/**
 * Send a message to one address (the tenant applicant, for example).
 *
 * @param {object} db
 * @param {string} to
 * @param {{subject: string, text: string, html?: string}} message
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function notifyAddress(db, to, message) {
  let transport = null;
  try {
    transport = await transporter(db);
    if (!transport) return { ok: false, reason: '邮件未配置（SMTP 尚未设置）' };
    const settings = await mailSettings(db);
    await transport.sendMail({
      from: settings.from || settings.user || 'noreply@localhost',
      to,
      subject: `[${settings.platformName}] ${message.subject}`,
      text: message.text,
      html: message.html,
    });
    return { ok: true };
  } catch (error) {
    console.warn('[mail] delivery failed:', error.message);
    return { ok: false, reason: error.message };
  } finally {
    if (transport) transport.close();
  }
}

module.exports = { notifyAdmins, notifyAddress };
