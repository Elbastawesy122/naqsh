# @naqsh/policy

| Item        | Value                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner phase | **F5** (Business Rules & Policy Engine)                                                                                                           |
| Spec        | §5, §16.1, §16.3, §23.2                                                                                                                           |
| Status      | **Empty.** The package exists and is wired into the workspace. F5 implements the `FIN-POL-007` rules as pure functions with full branch coverage. |

Business rules live only here. Other modules call these functions and never reimplement policy.
