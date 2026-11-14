from setuptools import setup, find_packages

setup(
    name="storeback",
    version="1.1.0",
    description="Official zero-dependency Python SDK for the Storeback Protocol (RFC-0402 v1.1 HTTP 402 Micropayment Vending)",
    author="Digitaura Protocol Working Group",
    url="https://github.com/digitaura-ai/storeback-protocol",
    license="Apache-2.0",
    packages=find_packages(),
    install_requires=[],
    extras_require={
        "xrpl": ["xrpl-py>=2.6.0"],
        "base": ["eth-account>=0.11.0", "web3>=6.15.0"],
    },
    python_requires=">=3.9",
)
