import importlib.util
import pathlib
import tempfile
import unittest
from PIL import Image

spec=importlib.util.spec_from_file_location('manual_ai_crop',pathlib.Path(__file__).resolve().parents[1]/'ocr/manual_ai_crop.py')
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class CropTests(unittest.TestCase):
    def test_scales_field_coordinates_without_resampling_pixels(self):
        with tempfile.TemporaryDirectory() as directory:
            source=pathlib.Path(directory)/'page.png'
            target=pathlib.Path(directory)/'field.png'
            image=Image.new('RGB',(200,300),'white')
            image.putpixel((30,40),(255,0,0))
            image.save(source)
            module.crop(source,target,[10,15,30,35],100,150)
            with Image.open(target) as cropped:
                self.assertEqual(cropped.size,(40,40))
                self.assertEqual(cropped.getpixel((10,10)),(255,0,0))
            with self.assertRaises(ValueError):
                module.crop(source,target,[-1,0,20,30],100,150)

if __name__=='__main__': unittest.main()
