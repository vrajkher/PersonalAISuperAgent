import unittest
from changes import changes

class ChangeTests(unittest.TestCase):
    def test_new_changed_deleted(self):
        report = changes({'old':b'a\n','file':b'old\n'}, {'file':b'new\n','new':b'b\n'})
        for marker in ('--- a/old', '+++ b/new', '-old', '+new'):
            self.assertIn(marker, report)

    def test_large_or_binary(self):
        self.assertEqual(changes({}, {'binary': b'\0'}), 'Changed file: binary\n')
        self.assertLess(len(changes({}, {'huge':b'1'*90000})), 100)

if __name__ == '__main__':
    unittest.main()
