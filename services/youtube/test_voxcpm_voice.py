import unittest, hashlib
from voxcpm_voice import blocks, OPENING,CLOSING,REFERENCE,REFERENCE_SHA256, continuous_groups
class VoiceContract(unittest.TestCase):
    def test_fixed_bookends(self):
        self.assertEqual(blocks(["Matéria 1","Matéria 2"]),[OPENING,"Matéria 1","Matéria 2",CLOSING])
    def test_continuous_take(self):
        self.assertEqual(continuous_groups(blocks(["Matéria 1","Matéria 2"])),["\n\n".join(blocks(["Matéria 1","Matéria 2"]))])
        self.assertGreater(len(continuous_groups(["a"*600,"b"*600])),1)
    def test_empty_rejected(self):
        with self.assertRaises(ValueError): blocks([])
    def test_reference_exact(self):
        self.assertEqual(hashlib.sha256(REFERENCE.read_bytes()).hexdigest(),REFERENCE_SHA256)
if __name__=="__main__":unittest.main()
