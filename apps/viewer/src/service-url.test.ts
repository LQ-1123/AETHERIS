import { describe, expect, it } from 'vitest';
import { serviceLoginError, validateServiceUrl } from './service-url';

describe('validateServiceUrl', () => {
  it('accepts HTTPS Service hosts and IP addresses', () => {
    expect(validateServiceUrl('https://pacs.example.com').hostname).toBe('pacs.example.com');
    expect(validateServiceUrl('https://192.168.1.20:8443').port).toBe('8443');
  });

  it('rejects Vite and preview Viewer ports', () => {
    expect(() => validateServiceUrl('https://192.168.1.20:5173')).toThrow('Viewer 页面');
    expect(() => validateServiceUrl('https://192.168.1.20:4173')).toThrow('Viewer 页面');
  });

  it('rejects plaintext, credentials, and malformed addresses', () => {
    expect(() => validateServiceUrl('http://pacs.example.com:8443')).toThrow('必须使用 HTTPS');
    expect(() => validateServiceUrl('https://user:secret@pacs.example.com')).toThrow('不能包含用户名或密码');
    expect(() => validateServiceUrl('not a url')).toThrow('格式无效');
  });

  it('turns raw routing and network failures into Service guidance', () => {
    expect(serviceLoginError(new Error('not found'))).toContain('未发现 PACS 登录接口');
    expect(serviceLoginError(new Error('PACS 返回 404: Not Found'))).toContain('Viewer 页面');
    expect(serviceLoginError(new TypeError('Failed to fetch'))).toContain('无法连接 PACS Service');
    expect(serviceLoginError(new Error('用户名或密码错误'))).toBe('用户名或密码错误');
  });
});
