import { NS, basicAuth, hrefIn, parseMultistatus, toProxyUrl } from './davClient.js';

describe('toProxyUrl', () => {
  it('maps an absolute URL onto the /dav/<host>/<path> scheme, keeping the port', () => {
    expect(toProxyUrl('https://p68-caldav.icloud.com:443/123/calendars/')).toBe('/dav/p68-caldav.icloud.com/123/calendars/');
    expect(toProxyUrl('https://dav.example.com:8443/a/b.ics')).toBe('/dav/dav.example.com:8443/a/b.ics');
  });
});

describe('basicAuth', () => {
  it('encodes UTF-8 credentials', () => {
    expect(basicAuth('a@b.com', 'pässword')).toBe(`Basic ${Buffer.from('a@b.com:pässword').toString('base64')}`);
  });
});

describe('parseMultistatus', () => {
  const xml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/">
  <d:response>
    <d:href>/123/calendars/home/</d:href>
    <d:propstat>
      <d:prop><d:displayname>Home</d:displayname><cs:getctag>abc</cs:getctag></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop><d:sync-token/></d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>https://other.example.com/principal/</d:href>
    <d:propstat>
      <d:prop><d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

  it('resolves hrefs and only exposes 2xx properties', () => {
    const [first, second] = parseMultistatus(xml, 'https://p1.example.com/123/calendars/');
    expect(first.href).toBe('https://p1.example.com/123/calendars/home/');
    expect(first.prop(NS.DAV, 'displayname').textContent).toBe('Home');
    expect(first.prop(NS.CS, 'getctag').textContent).toBe('abc');
    expect(first.prop(NS.DAV, 'sync-token')).toBeNull();

    expect(second.href).toBe('https://other.example.com/principal/');
    expect(hrefIn(second.prop(NS.DAV, 'current-user-principal'), 'https://p1.example.com/')).toBe(
      'https://p1.example.com/123/principal/'
    );
  });
});
