from pathlib import Path
from setuptools import find_packages, setup

_README = Path(__file__).with_name("README.md")
LONG_DESCRIPTION = _README.read_text(encoding="utf-8") if _README.exists() else ""

setup(
    name="nephis",
    version="1.1.1",
    long_description=LONG_DESCRIPTION,
    long_description_content_type="text/markdown",
    description="Python SDK for the verified NEPHIS launch surface: Eschaton execution, sandbox/project queries, telemetry and selected Mnemon engines",
    author="Mohit Raj Deo",
    author_email="mohit@mohitrajdeo.in",
    url="https://nephis.theeducode.com",
    packages=find_packages(),
    python_requires=">=3.8",
    install_requires=[
        "requests>=2.28.0",
    ],
    entry_points={
        "console_scripts": [
            "nephisctl=nephis.cli:main",
            "thanaton=thanaton.cli:main",
            "mnemon=mnemon.cli:main",
            "eschatonctl=eschaton.cli:main",
            "nephis-mcp=nephis.mcp:main",
        ],
    },
    classifiers=[
        "Programming Language :: Python :: 3",
        "Operating System :: POSIX :: Linux",
        "Operating System :: Microsoft :: Windows",
        "Topic :: Software Development :: Libraries :: Python Modules",
        "License :: OSI Approved :: Apache Software License",
    ],
)
