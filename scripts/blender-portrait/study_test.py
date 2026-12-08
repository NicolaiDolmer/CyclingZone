import unittest
from study import ages, fixtures, facial, read_inputs

class StudyContract(unittest.TestCase):
    def test_matrix_has_one_seed_and_all_liveries_at_each_age(self):
        genome, study = read_inputs()
        self.assertIsInstance(genome["seed"], int)
        self.assertEqual(list(ages(study)), [16, 25, 35, 60])
        self.assertEqual(len(fixtures(study)), 24)
        self.assertEqual(len({case["id"] for case in fixtures(study)}), 24)

    def test_face_shape_is_independent_of_livery_and_age(self):
        genome, study = read_inputs()
        base = facial(genome)
        self.assertGreaterEqual(len(base), 3)
        for case in fixtures(study):
            self.assertEqual(facial(genome), base)
            self.assertIn("face-fat", ages(study)[case["age"]])

if __name__ == "__main__":
    unittest.main()
