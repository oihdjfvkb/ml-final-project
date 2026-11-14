"""Launch the local graphical interface without a non-ASCII batch argument."""
import runpy
from pathlib import Path

runpy.run_path(str(Path(__file__).with_name("\u7c21\u6613\u5165\u53e3.py")), run_name="__main__")
