import unittest

from workflow import summarize_node_errors, workflow_for_run


class WorkflowTests(unittest.TestCase):
    def test_reports_skipped_output_ids_without_internal_error_details(self):
        graph = {"2": {"inputs": {}}, "7": {"inputs": {"images": ["2", 0]}}, "9": {"inputs": {"images": ["2", 0]}}}
        self.assertEqual(summarize_node_errors({"node_errors": {"2": {
            "dependent_outputs": ["9", "7", "9"],
            "errors": [{"message": "Invalid model selection", "details": "private path"}],
        }}}, graph), ["Skipped output nodes 7, 9 (node 2: Invalid model selection)."])
        self.assertEqual(summarize_node_errors({"node_errors": {}}, graph), [])

    def test_filters_misattributed_errors_across_independent_output_branches(self):
        graph = {
            "1": {"inputs": {}},
            "2": {"inputs": {"samples": ["1", 0]}},
            "3": {"inputs": {}},
            "4": {"inputs": {"samples": ["3", 0]}},
            "7": {"inputs": {"images": ["2", 0]}},
            "9": {"inputs": {"images": ["4", 0]}},
        }
        response = {"node_errors": {
            "1": {"dependent_outputs": ["7", "9"], "errors": [{"message": "Model unavailable"}]},
            "3": {"dependent_outputs": ["9"], "errors": [{"message": "Invalid sampler"}]},
        }}
        self.assertEqual(summarize_node_errors(response, graph), [
            "Skipped output nodes 7 (node 1: Model unavailable).",
            "Skipped output nodes 9 (node 3: Invalid sampler).",
        ])

    def test_image_saves_inside_output_directory(self):
        graph = {
            "1": {"class_type": "VAEDecode", "inputs": {}},
            "2": {"class_type": "SaveImage", "inputs": {"images": ["1", 0], "filename_prefix": "../bad"}},
        }
        self.assertEqual(workflow_for_run("image", graph)["2"]["inputs"], {
            "images": ["1", 0], "filename_prefix": "ComfyUI",
        })

    def test_video_gets_browser_compatible_encoding(self):
        graph = {
            "1": {"class_type": "CreateVideo", "inputs": {}},
            "2": {"class_type": "SaveVideo", "inputs": {"video": ["1", 0], "format": "mov"}},
        }
        inputs = workflow_for_run("video", graph)["2"]["inputs"]
        self.assertEqual((inputs["format"], inputs["format.codec"]), ("mp4", "h264"))
        with self.assertRaisesRegex(ValueError, "Use SaveImage"):
            workflow_for_run("image", graph)

    def test_3d_and_installed_pack_workflow(self):
        graph = {
            "1": {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": "model.gguf"}},
            "2": {"class_type": "SaveGLB", "inputs": {"mesh": ["1", 0], "filename_prefix": "../bad"}},
        }
        with self.assertRaisesRegex(ValueError, "unsupported node"):
            workflow_for_run("3d", graph)
        allowed = workflow_for_run("3d", graph, {"UnetLoaderGGUF"})
        self.assertEqual(allowed["2"]["inputs"], {"mesh": ["1", 0], "filename_prefix": "ComfyUI"})
        graph["1"]["inputs"]["unet_name"] = "../other.gguf"
        with self.assertRaisesRegex(ValueError, "model volume"):
            workflow_for_run("3d", graph, {"UnetLoaderGGUF"})

    def test_rejects_unsupported_nodes_models_and_links(self):
        for node, error in (
            ({"class_type": "LoadImage", "inputs": {}}, "unsupported node"),
            ({"class_type": "UNETLoader", "inputs": {"unet_name": "../model.safetensors"}}, "model volume"),
            ({"class_type": "KSampler", "inputs": {"model": ["missing", 0]}}, "Invalid workflow link"),
        ):
            with self.subTest(node=node), self.assertRaisesRegex(ValueError, error):
                workflow_for_run("image", {"1": node})
