import unittest
from unittest.mock import patch
from read import fetch,render

class ReadTest(unittest.TestCase):
    def test_no_private_connections(self):
        for ip in ['127.0.0.1','10.0.0.5','::1','169.254.169.254','::ffff:127.0.0.1']:
            with self.subTest(ip=ip), patch('socket.getaddrinfo',return_value=[(0,0,0,0,(ip,443))]):
                with self.assertRaises(ValueError):
                    fetch('https://example.org')
    def test_non_https_refused(self):
        for link in ['http://example.org','file:///etc/hosts','https://example.org:1234/']:
            with self.assertRaises(ValueError): fetch(link)
    def test_offline_snapshot(self):
        page=render(b'<body>Example<table><tr><td>Rs 200</td></tr></table><script>document.body.innerText="changed"</script></body>')
        self.assertIn('Example',page['body'])
        self.assertIn('Rs 200',page['tables'])
        self.assertNotIn('changed',page['body'])
        self.assertTrue(page['image'].startswith('iVBOR'))
if __name__=='__main__':unittest.main()
