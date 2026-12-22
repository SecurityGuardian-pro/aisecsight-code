'use strict';
/* 只看网站、不采集：不联网也能跑 */
process.env.COLLECT = 'off';
process.env.HOST = process.env.HOST || '127.0.0.1';
process.env.MOBILE = process.env.MOBILE || 'on';
require('../server.js');
