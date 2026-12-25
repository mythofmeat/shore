Feature: Choosing a model and its effort
  A model and the effort it puts into its thinking are chosen in one dialog and
  saved together. It opens from the message box, which names the model and the
  effort of the open thread, and from the other places that have a model.

  Background:
    Given the web client is open on the character "ada"
    And the thread "Garden" is open

  Rule: One choice covers the model and its effort

    Scenario: Choosing for the open thread
      When the user picks a model and an effort in the dialog and saves
      Then the dialog closes at once
      And the message box names the new model and effort, marked as being saved until Shore has them

    Scenario: A model is picked without an effort
      Given the user has set the effort "low" for the model "swift"
      And "Garden" uses the model "deep" at the effort "high"
      When the user picks "swift" in the dialog
      Then the dialog shows the effort "low" for it

    Scenario: The picked model has no effort of its own
      Given no effort has been set for the model "swift"
      And "Garden" uses the model "deep" at the effort "high"
      When the user picks "swift", which has the effort "high" too
      Then the dialog shows the effort "high" for it

    Scenario: A model that takes no effort
      When the user picks a model that has no levels of effort
      Then the dialog says so in place of the levels

  Rule: The user says what the choice is for

    Scenario Outline: Where the choice applies
      Given <thread>
      When the user opens the dialog from the message box
      Then a choice can be made for <places>

      Examples:
        | thread                             | places                                            |
        | "Garden" is in no project          | this thread, or as ada's default                  |
        | "Garden" is in the project "House" | this thread, for the project, or as ada's default |

    Scenario: Going back to the model that applies anyway
      Given "Garden" has a model and an effort of its own
      When the user chooses "Use ada's default" and saves
      Then "Garden" uses ada's default model again, at that model's effort

  Rule: Any model can be found in the list

    Scenario: Searching for a model
      When the user types part of a model's name
      Then the models that have it in either of their names are listed

    Scenario Outline: Narrowing or widening the list
      When the user ticks <box>
      Then <result>

      Examples:
        | box           | result                                      |
        | "Favorites"   | only the models marked with a star are left |
        | "Show hidden" | the models hidden from the list are added   |

    Scenario: Marking a favorite
      When the user presses the star beside a model
      Then the model is a favorite at once, without saving the dialog

  Rule: The user learns before saving what a choice would cost, and after it when it fails

    Scenario: The model can't read the thinking of the one before
      Given "Garden" has thinking in it that only some models can read
      When the user picks a model that can't read it
      Then the dialog says so before anything is saved

    Scenario: The choice for the open thread can't be saved
      When the user saves a choice that Shore refuses
      Then the user is told why
      And the message box names the model that is still in use
