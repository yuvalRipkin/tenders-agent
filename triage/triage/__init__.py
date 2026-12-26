"""Reads the documents of a tender, finds its conditions and answers questions about it.

The agent (src/ in this repository) asks for one tool at a time over a private network. This service
never contacts mr.gov.il, and holds nothing that cannot be made again. DESIGN.md explains the split.
"""
